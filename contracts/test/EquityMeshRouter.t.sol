// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

import {PoolManager} from "@uniswap/v4-core/src/PoolManager.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

import {EquityMeshRouter} from "../src/EquityMeshRouter.sol";
import {EquityMeshHook} from "../src/EquityMeshHook.sol";
import {MockUSDT} from "../src/MockUSDT.sol";
import {MockStock8056} from "../src/MockStock8056.sol";
import {HookMiner} from "../script/utils/HookMiner.sol";

/// @notice Router unit tests against a local PoolManager + EquityMeshHook (no RPC needed).
contract EquityMeshRouterTest is Test {
    using PoolIdLibrary for PoolKey;

    uint160 constant FLAGS = Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG;
    uint160 constant SQRT_PRICE_1_1 = 79228162514264337593543950336;
    bytes32 constant TAG = bytes32("equitymesh-baseline-bot");

    PoolManager manager;
    EquityMeshHook hook;
    EquityMeshRouter router;
    MockUSDT quoteToken;
    MockStock8056 stock;
    PoolKey key;

    address owner = address(this);
    address trader = makeAddr("trader");
    address attacker = makeAddr("attacker");

    event SwapExecuted(
        PoolId indexed poolId, address indexed trader, bool zeroForOne, uint256 amountIn, uint256 amountOut
    );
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
        vm.warp(1_000_000);
        manager = new PoolManager(owner);
        quoteToken = new MockUSDT(owner);
        stock = new MockStock8056("Mock NVDA", "mNVDA", owner);
        router = new EquityMeshRouter(IPoolManager(address(manager)), owner);

        bytes memory args = abi.encode(address(manager), owner);
        (, bytes32 salt) = HookMiner.find(address(this), FLAGS, type(EquityMeshHook).creationCode, args);
        hook = new EquityMeshHook{salt: salt}(IPoolManager(address(manager)), owner);

        (address a, address b) = address(quoteToken) < address(stock)
            ? (address(quoteToken), address(stock))
            : (address(stock), address(quoteToken));
        key = PoolKey(Currency.wrap(a), Currency.wrap(b), 3000, 60, IHooks(address(hook)));
        manager.initialize(key, SQRT_PRICE_1_1);

        quoteToken.mint(owner, 1e30);
        stock.mint(owner, 1e30);
        quoteToken.approve(address(router), type(uint256).max);
        stock.approve(address(router), type(uint256).max);
        router.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1e24, bytes32(0)), "");

        quoteToken.mint(trader, 1e24);
        stock.mint(trader, 1e24);
        vm.startPrank(trader);
        quoteToken.approve(address(router), type(uint256).max);
        stock.approve(address(router), type(uint256).max);
        vm.stopPrank();
    }

    // ------------------------------------------------------------------
    // Swaps
    // ------------------------------------------------------------------

    function test_SwapExactInputBothDirections() public {
        for (uint256 i; i < 2; i++) {
            bool zeroForOne = i == 0;
            (address tokenIn, address tokenOut) = zeroForOne
                ? (Currency.unwrap(key.currency0), Currency.unwrap(key.currency1))
                : (Currency.unwrap(key.currency1), Currency.unwrap(key.currency0));
            uint256 inBefore = _bal(tokenIn, trader);
            uint256 outBefore = _bal(tokenOut, trader);

            vm.prank(trader);
            uint256 out = router.swapExactInputSingle(key, zeroForOne, 1e18, 0.99e18, block.timestamp, "");

            assertEq(inBefore - _bal(tokenIn, trader), 1e18, "exact input pulled");
            assertEq(_bal(tokenOut, trader) - outBefore, out, "output delivered to trader");
            assertGt(out, 0.99e18);
        }
        _assertRouterHoldsNothing();
    }

    function test_SwapEmitsRouterAndHookEvents() public {
        vm.expectEmit(true, true, true, false, address(hook));
        emit EquityMeshSwap(key.toId(), address(router), TAG, 0, 0, 0, 0);
        vm.expectEmit(true, true, false, false, address(router));
        emit SwapExecuted(key.toId(), trader, true, 0, 0);

        vm.prank(trader);
        router.swapExactInputSingle(key, true, 1e18, 0, block.timestamp, abi.encode(TAG));
    }

    function test_RevertWhen_OutputBelowMinimum() public {
        vm.prank(trader);
        try router.swapExactInputSingle(key, true, 1e18, 1e18, block.timestamp, "") {
            fail("should revert: 1:1 pool with 0.3% fee cannot return 1e18");
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), EquityMeshRouter.InsufficientOutput.selector);
        }
    }

    function test_RevertWhen_DeadlinePassed() public {
        uint256 deadline = block.timestamp - 1;
        vm.prank(trader);
        vm.expectRevert(abi.encodeWithSelector(EquityMeshRouter.DeadlineExpired.selector, deadline));
        router.swapExactInputSingle(key, true, 1e18, 0, deadline, "");
    }

    function test_RevertWhen_ZeroAmount() public {
        vm.prank(trader);
        vm.expectRevert(EquityMeshRouter.InvalidAmount.selector);
        router.swapExactInputSingle(key, true, 0, 0, block.timestamp, "");
    }

    function test_RevertWhen_NativeCurrencyPool() public {
        PoolKey memory native = PoolKey(Currency.wrap(address(0)), key.currency1, 3000, 60, IHooks(address(0)));
        vm.expectRevert(EquityMeshRouter.NativeCurrencyNotSupported.selector);
        router.swapExactInputSingle(native, true, 1, 0, block.timestamp, "");
    }

    function test_RevertWhen_UnlockCallbackNotFromPoolManager() public {
        vm.expectRevert(EquityMeshRouter.NotPoolManager.selector);
        router.unlockCallback("");
    }

    // ------------------------------------------------------------------
    // Liquidity (owner only)
    // ------------------------------------------------------------------

    function test_OwnerCanRemoveLiquidityAndReceivesTokens() public {
        uint256 quoteBefore = quoteToken.balanceOf(owner);
        uint256 stockBefore = stock.balanceOf(owner);
        router.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, -1e23, bytes32(0)), "");
        assertGt(quoteToken.balanceOf(owner), quoteBefore);
        assertGt(stock.balanceOf(owner), stockBefore);
        _assertRouterHoldsNothing();
    }

    function test_RevertWhen_NonOwnerRemovesLiquidity() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, attacker));
        router.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, -1e23, bytes32(0)), "");
    }

    function test_RevertWhen_NonOwnerAddsLiquidity() public {
        vm.prank(attacker);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, attacker));
        router.modifyLiquidity(key, ModifyLiquidityParams(-600, 600, 1e18, bytes32(0)), "");
    }

    // ------------------------------------------------------------------

    function _bal(address token, address who) internal view returns (uint256) {
        return MockUSDT(token).balanceOf(who);
    }

    function _assertRouterHoldsNothing() internal view {
        assertEq(quoteToken.balanceOf(address(router)), 0);
        assertEq(stock.balanceOf(address(router)), 0);
    }
}
