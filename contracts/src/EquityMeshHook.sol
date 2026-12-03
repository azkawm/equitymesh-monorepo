// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {BeforeSwapDelta, BeforeSwapDeltaLibrary} from "@uniswap/v4-core/src/types/BeforeSwapDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// @title EquityMeshHook
/// @notice Minimal, non-upgradeable Uniswap v4 hook that enforces only what it can verify
///         inside its own pool/transaction context:
///           - beforeInitialize: only the owner can create pools that use this hook (asset allowlist)
///           - beforeSwap:       emergency pause (swaps only; liquidity can always be removed)
///           - afterSwap:        per-pool max swap size on the *actual* amounts swapped,
///                               plus an EquityMeshSwap event for monitoring / attribution
/// @dev The hook does NOT know cross-chain prices, bridge status, or total exposure. Those checks
///      live in the off-chain risk engine.
contract EquityMeshHook is IHooks, Ownable {
    using PoolIdLibrary for PoolKey;
    using BalanceDeltaLibrary for BalanceDelta;
    using StateLibrary for IPoolManager;

    /// @dev 0 means "no limit" for that currency.
    struct SwapLimit {
        uint128 maxAmount0;
        uint128 maxAmount1;
    }

    IPoolManager public immutable poolManager;
    bool public paused;
    mapping(PoolId => SwapLimit) public swapLimits;

    event PausedSet(bool paused);
    event SwapLimitSet(PoolId indexed poolId, uint128 maxAmount0, uint128 maxAmount1);
    event PoolRegistered(
        PoolId indexed poolId, Currency currency0, Currency currency1, uint24 fee, int24 tickSpacing
    );
    /// @param sender       the router that called PoolManager.swap (not necessarily the end user)
    /// @param executorTag  optional bytes32 passed by the executor in hookData (0 if absent)
    event EquityMeshSwap(
        PoolId indexed poolId,
        address indexed sender,
        bytes32 indexed executorTag,
        int128 amount0,
        int128 amount1,
        uint160 sqrtPriceX96After,
        int24 tickAfter
    );

    error NotPoolManager();
    error HookNotImplemented();
    error SwapsPaused();
    error UnauthorizedPoolCreator(address sender);
    error SwapExceedsLimit(uint256 amount0, uint256 amount1, uint128 maxAmount0, uint128 maxAmount1);

    modifier onlyPoolManager() {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        _;
    }

    constructor(IPoolManager _poolManager, address initialOwner) Ownable(initialOwner) {
        poolManager = _poolManager;
        // Reverts unless this contract was deployed at an address whose low bits encode these permissions.
        Hooks.validateHookPermissions(IHooks(address(this)), getHookPermissions());
    }

    function getHookPermissions() public pure returns (Hooks.Permissions memory) {
        return Hooks.Permissions({
            beforeInitialize: true,
            afterInitialize: false,
            beforeAddLiquidity: false,
            afterAddLiquidity: false,
            beforeRemoveLiquidity: false,
            afterRemoveLiquidity: false,
            beforeSwap: true,
            afterSwap: true,
            beforeDonate: false,
            afterDonate: false,
            beforeSwapReturnDelta: false,
            afterSwapReturnDelta: false,
            afterAddLiquidityReturnDelta: false,
            afterRemoveLiquidityReturnDelta: false
        });
    }

    // ------------------------------------------------------------------
    // Admin (owner only)
    // ------------------------------------------------------------------

    function setPaused(bool paused_) external onlyOwner {
        paused = paused_;
        emit PausedSet(paused_);
    }

    function setSwapLimit(PoolKey calldata key, uint128 maxAmount0, uint128 maxAmount1) external onlyOwner {
        PoolId id = key.toId();
        swapLimits[id] = SwapLimit(maxAmount0, maxAmount1);
        emit SwapLimitSet(id, maxAmount0, maxAmount1);
    }

    // ------------------------------------------------------------------
    // Hook callbacks
    // ------------------------------------------------------------------

    function beforeInitialize(address sender, PoolKey calldata key, uint160)
        external
        onlyPoolManager
        returns (bytes4)
    {
        if (sender != owner()) revert UnauthorizedPoolCreator(sender);
        emit PoolRegistered(key.toId(), key.currency0, key.currency1, key.fee, key.tickSpacing);
        return IHooks.beforeInitialize.selector;
    }

    function beforeSwap(address, PoolKey calldata, SwapParams calldata, bytes calldata)
        external
        view
        onlyPoolManager
        returns (bytes4, BeforeSwapDelta, uint24)
    {
        if (paused) revert SwapsPaused();
        return (IHooks.beforeSwap.selector, BeforeSwapDeltaLibrary.ZERO_DELTA, 0);
    }

    function afterSwap(
        address sender,
        PoolKey calldata key,
        SwapParams calldata,
        BalanceDelta delta,
        bytes calldata hookData
    ) external onlyPoolManager returns (bytes4, int128) {
        PoolId id = key.toId();
        _enforceLimit(id, delta);
        bytes32 tag = hookData.length >= 32 ? bytes32(hookData[:32]) : bytes32(0);
        _emitSwap(id, sender, tag, delta);
        return (IHooks.afterSwap.selector, 0);
    }

    function _enforceLimit(PoolId id, BalanceDelta delta) private view {
        SwapLimit memory limit = swapLimits[id];
        uint256 abs0 = _abs(delta.amount0());
        uint256 abs1 = _abs(delta.amount1());
        if ((limit.maxAmount0 != 0 && abs0 > limit.maxAmount0) || (limit.maxAmount1 != 0 && abs1 > limit.maxAmount1))
        {
            revert SwapExceedsLimit(abs0, abs1, limit.maxAmount0, limit.maxAmount1);
        }
    }

    function _emitSwap(PoolId id, address sender, bytes32 tag, BalanceDelta delta) private {
        (uint160 sqrtPriceX96, int24 tick,,) = poolManager.getSlot0(id);
        emit EquityMeshSwap(id, sender, tag, delta.amount0(), delta.amount1(), sqrtPriceX96, tick);
    }

    // ------------------------------------------------------------------
    // Unused callbacks (their permission bits are off, so PoolManager never calls them)
    // ------------------------------------------------------------------

    function afterInitialize(address, PoolKey calldata, uint160, int24) external pure returns (bytes4) {
        revert HookNotImplemented();
    }

    function beforeAddLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterAddLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeRemoveLiquidity(address, PoolKey calldata, ModifyLiquidityParams calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterRemoveLiquidity(
        address,
        PoolKey calldata,
        ModifyLiquidityParams calldata,
        BalanceDelta,
        BalanceDelta,
        bytes calldata
    ) external pure returns (bytes4, BalanceDelta) {
        revert HookNotImplemented();
    }

    function beforeDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function afterDonate(address, PoolKey calldata, uint256, uint256, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        revert HookNotImplemented();
    }

    function _abs(int128 x) private pure returns (uint256) {
        return x < 0 ? uint256(-int256(x)) : uint256(int256(x));
    }
}
