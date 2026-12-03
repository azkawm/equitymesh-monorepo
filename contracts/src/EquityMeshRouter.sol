// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "@uniswap/v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

/// @title EquityMeshRouter
/// @notice Minimal, non-upgradeable Uniswap v4 router for EquityMesh pools (ERC-20 pairs only).
///   - swapExactInputSingle: anyone. minAmountOut and deadline are enforced ON-CHAIN; the whole
///     transaction reverts if either fails. Tokens are pulled from / sent to msg.sender.
///   - modifyLiquidity: owner only. v4 records positions under this router's address, so
///     restricting the caller is what stops anyone else from withdrawing the liquidity.
contract EquityMeshRouter is IUnlockCallback, Ownable {
    using SafeERC20 for IERC20;
    using BalanceDeltaLibrary for BalanceDelta;
    using PoolIdLibrary for PoolKey;

    enum Action {
        SWAP,
        MODIFY_LIQUIDITY
    }

    struct SwapData {
        PoolKey key;
        bool zeroForOne;
        uint256 amountIn;
        uint256 minAmountOut;
        address trader; // pays input, receives output
        bytes hookData;
    }

    struct LiquidityData {
        PoolKey key;
        ModifyLiquidityParams params;
        address owner; // pays / receives tokens
        bytes hookData;
    }

    IPoolManager public immutable poolManager;

    /// @param trader the EOA/contract that called the router (authenticated, unlike hookData tags)
    event SwapExecuted(
        PoolId indexed poolId, address indexed trader, bool zeroForOne, uint256 amountIn, uint256 amountOut
    );
    event LiquidityModified(PoolId indexed poolId, int256 liquidityDelta, int128 amount0, int128 amount1);

    error NotPoolManager();
    error DeadlineExpired(uint256 deadline);
    error InsufficientOutput(uint256 amountOut, uint256 minAmountOut);
    error InvalidAmount();
    error NativeCurrencyNotSupported();
    error UnexpectedSwapDelta();

    constructor(IPoolManager _poolManager, address initialOwner) Ownable(initialOwner) {
        poolManager = _poolManager;
    }

    // ------------------------------------------------------------------
    // External
    // ------------------------------------------------------------------

    /// @notice Exact-input swap. Caller must have approved this router for the input token.
    function swapExactInputSingle(
        PoolKey calldata key,
        bool zeroForOne,
        uint256 amountIn,
        uint256 minAmountOut,
        uint256 deadline,
        bytes calldata hookData
    ) external returns (uint256 amountOut) {
        if (block.timestamp > deadline) revert DeadlineExpired(deadline);
        if (amountIn == 0 || amountIn > uint256(type(int256).max)) revert InvalidAmount();
        _requireErc20Pair(key);

        SwapData memory data = SwapData(key, zeroForOne, amountIn, minAmountOut, msg.sender, hookData);
        bytes memory result = poolManager.unlock(abi.encode(Action.SWAP, abi.encode(data)));
        uint256 paid;
        (paid, amountOut) = abi.decode(result, (uint256, uint256));

        emit SwapExecuted(key.toId(), msg.sender, zeroForOne, paid, amountOut);
    }

    /// @notice Add (positive liquidityDelta) or remove (negative) liquidity. Owner only.
    ///         Owner must have approved this router for both tokens when adding.
    function modifyLiquidity(PoolKey calldata key, ModifyLiquidityParams calldata params, bytes calldata hookData)
        external
        onlyOwner
        returns (BalanceDelta delta)
    {
        _requireErc20Pair(key);
        LiquidityData memory data = LiquidityData(key, params, msg.sender, hookData);
        bytes memory result = poolManager.unlock(abi.encode(Action.MODIFY_LIQUIDITY, abi.encode(data)));
        delta = abi.decode(result, (BalanceDelta));

        emit LiquidityModified(key.toId(), params.liquidityDelta, delta.amount0(), delta.amount1());
    }

    /// @dev Only callable by the PoolManager, and the PoolManager only calls back the contract that
    ///      invoked unlock(), so `data` always originates from this router's own functions above.
    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(poolManager)) revert NotPoolManager();
        (Action action, bytes memory inner) = abi.decode(data, (Action, bytes));
        if (action == Action.SWAP) return _handleSwap(abi.decode(inner, (SwapData)));
        return _handleLiquidity(abi.decode(inner, (LiquidityData)));
    }

    // ------------------------------------------------------------------
    // Internal
    // ------------------------------------------------------------------

    function _handleSwap(SwapData memory d) internal returns (bytes memory) {
        BalanceDelta delta = poolManager.swap(
            d.key,
            SwapParams({
                zeroForOne: d.zeroForOne,
                amountSpecified: -int256(d.amountIn), // negative = exact input
                sqrtPriceLimitX96: d.zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            d.hookData
        );

        int128 inDelta = d.zeroForOne ? delta.amount0() : delta.amount1();
        int128 outDelta = d.zeroForOne ? delta.amount1() : delta.amount0();
        if (inDelta > 0 || outDelta < 0) revert UnexpectedSwapDelta();

        uint256 paid = uint256(uint128(-inDelta));
        uint256 received = uint256(uint128(outDelta));
        if (received < d.minAmountOut) revert InsufficientOutput(received, d.minAmountOut);

        (Currency inCurrency, Currency outCurrency) =
            d.zeroForOne ? (d.key.currency0, d.key.currency1) : (d.key.currency1, d.key.currency0);
        _settle(inCurrency, d.trader, paid);
        _take(outCurrency, d.trader, received);
        return abi.encode(paid, received);
    }

    function _handleLiquidity(LiquidityData memory d) internal returns (bytes memory) {
        (BalanceDelta delta,) = poolManager.modifyLiquidity(d.key, d.params, d.hookData);
        _settleOrTake(d.key.currency0, d.owner, delta.amount0());
        _settleOrTake(d.key.currency1, d.owner, delta.amount1());
        return abi.encode(delta);
    }

    function _settleOrTake(Currency currency, address account, int128 amount) internal {
        if (amount < 0) _settle(currency, account, uint256(uint128(-amount)));
        else if (amount > 0) _take(currency, account, uint256(uint128(amount)));
    }

    /// @dev Pay `amount` of `currency` owed to the PoolManager, pulled from `payer`.
    function _settle(Currency currency, address payer, uint256 amount) internal {
        if (amount == 0) return;
        poolManager.sync(currency);
        IERC20(Currency.unwrap(currency)).safeTransferFrom(payer, address(poolManager), amount);
        poolManager.settle();
    }

    function _take(Currency currency, address to, uint256 amount) internal {
        if (amount == 0) return;
        poolManager.take(currency, to, amount);
    }

    function _requireErc20Pair(PoolKey calldata key) internal pure {
        if (key.currency0.isAddressZero() || key.currency1.isAddressZero()) revert NativeCurrencyNotSupported();
    }
}
