// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {CustomRevert} from "@uniswap/v4-core/src/libraries/CustomRevert.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";

import {EquityMeshHook} from "../src/EquityMeshHook.sol";
import {MockUSDT} from "../src/MockUSDT.sol";
import {MockStock8056} from "../src/MockStock8056.sol";
import {HookMiner} from "../script/utils/HookMiner.sol";

/// @notice Hook unit tests against a local PoolManager (no RPC needed).
contract EquityMeshHookTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 constant FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG;
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    bytes32 constant TAG = bytes32("equitymesh-baseline-bot");

    PoolManager manager;
    EquityMeshHook hook;
    PoolSwapTest swapRouter;
    PoolModifyLiquidityTest lpRouter;
    MockUSDT quoteToken;
    MockStock8056 stock;
    PoolKey key;

    address alice = makeAddr("alice");
    address trader = makeAddr("trader");

    event EquityMeshSwap(
        PoolId indexed poolId,
        address indexed sender,
        bytes32 indexed executorTag,
        int128 amount0,
        int128 amount1,
        uint160 sqrtPriceX96After,
        int24 tickAfter
    );

    function setUp() public {
        manager = new PoolManager(address(this));
        swapRouter = new PoolSwapTest(manager);
        lpRouter = new PoolModifyLiquidityTest(manager);
        quoteToken = new MockUSDT(address(this));
        stock = new MockStock8056("Mock NVDA", "mNVDA", address(this));

        bytes memory args = abi.encode(address(manager), address(this));
        (address expected, bytes32 salt) =
            HookMiner.find(address(this), FLAGS, type(EquityMeshHook).creationCode, args);
        hook = new EquityMeshHook{salt: salt}(IPoolManager(address(manager)), address(this));
        assertEq(address(hook), expected, "mined address mismatch");

        (address a, address b) = address(quoteToken) < address(stock)
            ? (address(quoteToken), address(stock))
            : (address(stock), address(quoteToken));
        key = PoolKey(Currency.wrap(a), Currency.wrap(b), 3000, 60, IHooks(address(hook)));
        manager.initialize(key, SQRT_PRICE_1_1);

        // 1:1 raw price; deep liquidity so test swaps barely move the price.
        quoteToken.mint(address(this), 1e30);
        stock.mint(address(this), 1e30);
        quoteToken.approve(address(lpRouter), type(uint256).max);
        stock.approve(address(lpRouter), type(uint256).max);
        lpRouter.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1e24, bytes32(0)), "");

        quoteToken.mint(trader, 1e24);
        stock.mint(trader, 1e24);
        vm.startPrank(trader);
        quoteToken.approve(address(swapRouter), type(uint256).max);
        stock.approve(address(swapRouter), type(uint256).max);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // Deployment
    // ------------------------------------------------------------------

    function test_AddressEncodesPermissions() public view {
        assertEq(uint160(address(hook)) & Hooks.ALL_HOOK_MASK, FLAGS);
        assertEq(address(hook.poolManager()), address(manager));
        assertEq(hook.owner(), address(this));
    }

    function test_RevertWhen_DeployedAtWrongAddress() public {
        vm.expectRevert(abi.encodeWithSelector(Hooks.HookAddressNotValid.selector, _nextCreateAddress()));
        new EquityMeshHook(IPoolManager(address(manager)), address(this));
    }

    // ------------------------------------------------------------------
    // beforeInitialize: pool creation allowlist
    // ------------------------------------------------------------------

    function test_RevertWhen_NonOwnerCreatesPool() public {
        PoolKey memory other = PoolKey(key.currency0, key.currency1, 500, 10, IHooks(address(hook)));
        vm.prank(alice);
        try manager.initialize(other, SQRT_PRICE_1_1) {
            fail("non-owner should not create a hooked pool");
        } catch (bytes memory reason) {
            _assertHookError(reason, IHooks.beforeInitialize.selector, EquityMeshHook.UnauthorizedPoolCreator.selector);
        }
    }

    // ------------------------------------------------------------------
    // beforeSwap: pause
    // ------------------------------------------------------------------

    function test_SwapWorksAndEmitsEvent() public {
        vm.expectEmit(true, true, true, false, address(hook));
        emit EquityMeshSwap(key.toId(), address(swapRouter), TAG, 0, 0, 0, 0);
        _swap(true, 1e18, abi.encode(TAG));
    }

    function test_EventTagIsZeroWithoutHookData() public {
        vm.expectEmit(true, true, true, false, address(hook));
        emit EquityMeshSwap(key.toId(), address(swapRouter), bytes32(0), 0, 0, 0, 0);
        _swap(true, 1e18, "");
    }

    function test_RevertWhen_Paused() public {
        hook.setPaused(true);
        try this.swapExternal(true, 1e18) {
            fail("swap should revert while paused");
        } catch (bytes memory reason) {
            _assertHookError(reason, IHooks.beforeSwap.selector, EquityMeshHook.SwapsPaused.selector);
        }
    }

    function test_UnpauseRestoresSwaps() public {
        hook.setPaused(true);
        hook.setPaused(false);
        _swap(true, 1e18, "");
    }

    function test_LiquidityCanBeRemovedWhilePaused() public {
        hook.setPaused(true);
        lpRouter.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, -1e23, bytes32(0)), "");
    }

    // ------------------------------------------------------------------
    // afterSwap: max swap size
    // ------------------------------------------------------------------

    function test_SwapWithinLimitPasses() public {
        hook.setSwapLimit(key, 10e18, 10e18);
        _swap(true, 5e18, "");
        _swap(false, 5e18, "");
    }

    function test_RevertWhen_ExactInputExceedsLimit() public {
        hook.setSwapLimit(key, 10e18, 10e18);
        try this.swapExternal(true, 11e18) {
            fail("oversized swap should revert");
        } catch (bytes memory reason) {
            _assertHookError(reason, IHooks.afterSwap.selector, EquityMeshHook.SwapExceedsLimit.selector);
        }
    }

    function test_RevertWhen_ExactOutputExceedsLimitOnInputSide() public {
        // Exact-output swap: the user specifies 9.99 out (under the limit), but must pay > 10 in.
        hook.setSwapLimit(key, 10e18, 0);
        try this.swapExactOutExternal(true, 9.99e18) {
            fail("input side should exceed the limit");
        } catch (bytes memory reason) {
            _assertHookError(reason, IHooks.afterSwap.selector, EquityMeshHook.SwapExceedsLimit.selector);
        }
    }

    function test_ZeroLimitMeansUnlimited() public {
        hook.setSwapLimit(key, 0, 0);
        _swap(true, 1_000e18, "");
    }

    // ------------------------------------------------------------------
    // Access control
    // ------------------------------------------------------------------

    function test_RevertWhen_NonOwnerAdmin() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        hook.setPaused(true);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        hook.setSwapLimit(key, 1, 1);
        vm.stopPrank();
    }

    function test_RevertWhen_CallbackNotFromPoolManager() public {
        vm.expectRevert(EquityMeshHook.NotPoolManager.selector);
        hook.beforeSwap(address(this), key, SwapParams(true, -1, 0), "");
    }

    // ------------------------------------------------------------------
    // Helpers
    // ------------------------------------------------------------------

    function swapExternal(bool zeroForOne, uint256 amountIn) external {
        _swap(zeroForOne, amountIn, "");
    }

    function swapExactOutExternal(bool zeroForOne, uint256 amountOut) external {
        vm.prank(trader);
        swapRouter.swap(
            key,
            SwapParams(zeroForOne, int256(amountOut), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1),
            PoolSwapTest.TestSettings(false, false),
            ""
        );
    }

    function _swap(bool zeroForOne, uint256 amountIn, bytes memory hookData) internal {
        vm.prank(trader);
        swapRouter.swap(
            key,
            SwapParams(zeroForOne, -int256(amountIn), zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1),
            PoolSwapTest.TestSettings(false, false),
            hookData
        );
    }

    /// @dev PoolManager wraps hook reverts as WrappedError(hook, callbackSelector, innerReason, details).
    function _assertHookError(bytes memory reason, bytes4 callback, bytes4 innerError) internal view {
        assertEq(bytes4(reason), CustomRevert.WrappedError.selector, "not a wrapped hook error");
        bytes memory args = new bytes(reason.length - 4);
        for (uint256 i; i < args.length; i++) {
            args[i] = reason[i + 4];
        }
        (address target, bytes4 selector, bytes memory inner,) = abi.decode(args, (address, bytes4, bytes, bytes));
        assertEq(target, address(hook), "error not from hook");
        assertEq(selector, callback, "wrong hook callback");
        assertEq(bytes4(inner), innerError, "wrong inner error");
    }

    function _nextCreateAddress() internal view returns (address) {
        return vm.computeCreateAddress(address(this), vm.getNonce(address(this)));
    }
}
