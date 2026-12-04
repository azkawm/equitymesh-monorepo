// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {MockStock8056} from "../src/MockStock8056.sol";
import {ScaledUIMultiplier} from "../src/ScaledUIMultiplier.sol";
import {
    IScaledUIAmount,
    IScaledUIAmountNewUIMultiplier,
    IScaledUIAmountConversion,
    IScaledUIAmountBalances
} from "../src/interfaces/IScaledUIAmount.sol";

contract MockStock8056Test is Test {
    // Interface IDs as stated in the ERC-8056 spec.
    bytes4 constant ID_SCALED_UI_AMOUNT = 0xa60bf13d;
    bytes4 constant ID_NEW_UI_MULTIPLIER = 0x4bd27648;
    bytes4 constant ID_CONVERSION = 0x57854fc3;
    bytes4 constant ID_BALANCES = 0xd890fd71;

    event UIMultiplierUpdated(uint256 oldMultiplier, uint256 newMultiplier, uint256 effectiveAtTimestamp);
    event UIMultiplierUpdateCancelled(uint256 cancelledMultiplier, uint256 cancelledEffectiveAt);
    event TransferWithUIAmount(address indexed from, address indexed to, uint256 amount, uint256 uiAmount);

    MockStock8056 stock;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        vm.warp(1_000_000);
        stock = new MockStock8056("Mock NVDA", "mNVDA", owner);
    }

    // --- metadata / supply ---------------------------------------------------

    function test_Metadata() public view {
        assertEq(stock.name(), "Mock NVDA");
        assertEq(stock.symbol(), "mNVDA");
        assertEq(stock.decimals(), 18);
        assertEq(stock.owner(), owner);
        assertEq(stock.uiMultiplier(), 1e18);
        assertEq(stock.newUIMultiplier(), 1e18);
        assertEq(stock.effectiveAt(), 0);
    }

    function test_RevertWhen_NonOwnerMints() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        stock.mint(alice, 1);
    }

    // --- ERC-165 -------------------------------------------------------------

    function test_InterfaceIdsMatchSpec() public pure {
        assertEq(type(IScaledUIAmount).interfaceId, ID_SCALED_UI_AMOUNT);
        assertEq(type(IScaledUIAmountNewUIMultiplier).interfaceId, ID_NEW_UI_MULTIPLIER);
        assertEq(type(IScaledUIAmountConversion).interfaceId, ID_CONVERSION);
        assertEq(type(IScaledUIAmountBalances).interfaceId, ID_BALANCES);
    }

    function test_SupportsInterface() public view {
        assertTrue(stock.supportsInterface(ID_SCALED_UI_AMOUNT));
        assertTrue(stock.supportsInterface(ID_NEW_UI_MULTIPLIER));
        assertTrue(stock.supportsInterface(ID_CONVERSION));
        assertTrue(stock.supportsInterface(ID_BALANCES));
        assertTrue(stock.supportsInterface(type(IERC165).interfaceId));
        assertFalse(stock.supportsInterface(0xffffffff));
    }

    // --- multiplier scheduling ------------------------------------------------

    function test_ScheduledMultiplierTakesEffectAtTimestamp() public {
        uint256 at = block.timestamp + 1 days;

        vm.expectEmit(address(stock));
        emit UIMultiplierUpdated(1e18, 2e18, at);
        vm.prank(owner);
        stock.setUIMultiplier(2e18, at);

        assertEq(stock.uiMultiplier(), 1e18, "not yet effective");
        assertEq(stock.newUIMultiplier(), 2e18);
        assertEq(stock.effectiveAt(), at);

        vm.warp(at - 1);
        assertEq(stock.uiMultiplier(), 1e18);
        vm.warp(at);
        assertEq(stock.uiMultiplier(), 2e18, "effective at timestamp");
    }

    function test_NewScheduleAfterPreviousTookEffectPromotesIt() public {
        vm.startPrank(owner);
        stock.setUIMultiplier(2e18, block.timestamp + 1 days);
        vm.warp(block.timestamp + 2 days);

        uint256 at = block.timestamp + 1 days;
        vm.expectEmit(address(stock));
        emit UIMultiplierUpdated(2e18, 3e18, at);
        stock.setUIMultiplier(3e18, at);
        vm.stopPrank();

        assertEq(stock.uiMultiplier(), 2e18, "promoted multiplier stays until new one is effective");
        vm.warp(at);
        assertEq(stock.uiMultiplier(), 3e18);
    }

    function test_NewScheduleSupersedesPendingOne() public {
        uint256 first = block.timestamp + 1 days;
        uint256 second = block.timestamp + 2 days;

        vm.startPrank(owner);
        stock.setUIMultiplier(2e18, first);

        vm.expectEmit(address(stock));
        emit UIMultiplierUpdateCancelled(2e18, first);
        vm.expectEmit(address(stock));
        emit UIMultiplierUpdated(1e18, 5e17, second);
        stock.setUIMultiplier(5e17, second);
        vm.stopPrank();

        vm.warp(first);
        assertEq(stock.uiMultiplier(), 1e18, "superseded update never applies");
        vm.warp(second);
        assertEq(stock.uiMultiplier(), 5e17);
    }

    function test_CancelPendingUpdate() public {
        uint256 at = block.timestamp + 1 days;
        vm.startPrank(owner);
        stock.setUIMultiplier(2e18, at);

        vm.expectEmit(address(stock));
        emit UIMultiplierUpdateCancelled(2e18, at);
        stock.cancelUIMultiplierUpdate();
        vm.stopPrank();

        assertEq(stock.newUIMultiplier(), 1e18);
        assertEq(stock.effectiveAt(), 0);
        vm.warp(at);
        assertEq(stock.uiMultiplier(), 1e18);
    }

    function test_RevertWhen_CancelWithNothingPending() public {
        vm.prank(owner);
        vm.expectRevert(ScaledUIMultiplier.NoPendingUpdate.selector);
        stock.cancelUIMultiplierUpdate();
    }

    function test_RevertWhen_CancelAfterUpdateTookEffect() public {
        uint256 at = block.timestamp + 1 days;
        vm.prank(owner);
        stock.setUIMultiplier(2e18, at);
        vm.warp(at);
        vm.prank(owner);
        vm.expectRevert(ScaledUIMultiplier.NoPendingUpdate.selector);
        stock.cancelUIMultiplierUpdate();
    }

    function test_RevertWhen_ZeroMultiplier() public {
        vm.prank(owner);
        vm.expectRevert(ScaledUIMultiplier.InvalidMultiplier.selector);
        stock.setUIMultiplier(0, block.timestamp + 1);
    }

    function test_RevertWhen_EffectiveAtNotInFuture() public {
        vm.prank(owner);
        vm.expectRevert(ScaledUIMultiplier.EffectiveAtNotInFuture.selector);
        stock.setUIMultiplier(2e18, block.timestamp);
    }

    function test_RevertWhen_NonOwnerSetsOrCancels() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        stock.setUIMultiplier(2e18, block.timestamp + 1);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        stock.cancelUIMultiplierUpdate();
        vm.stopPrank();
    }

    // --- raw vs UI amounts ---------------------------------------------------

    function test_RawBalancesUnchangedBySplit() public {
        vm.prank(owner);
        stock.mint(alice, 100e18);

        uint256 at = block.timestamp + 1;
        vm.prank(owner);
        stock.setUIMultiplier(4e18, at); // 4-for-1 split
        vm.warp(at);

        assertEq(stock.balanceOf(alice), 100e18, "raw balance unchanged");
        assertEq(stock.totalSupply(), 100e18);
        assertEq(stock.balanceOfUI(alice), 400e18, "UI balance scaled");
        assertEq(stock.totalSupplyUI(), 400e18);
        assertEq(stock.toUIAmount(1e18), 4e18);
        assertEq(stock.fromUIAmount(4e18), 1e18);
    }

    function test_TransferUsesRawAmountAndEmitsUIAmount() public {
        vm.prank(owner);
        stock.mint(alice, 100e18);
        uint256 at = block.timestamp + 1;
        vm.prank(owner);
        stock.setUIMultiplier(15e17, at); // 1.5x
        vm.warp(at);

        vm.expectEmit(true, true, false, true, address(stock));
        emit TransferWithUIAmount(alice, bob, 10e18, 15e18);
        vm.prank(alice);
        stock.transfer(bob, 10e18);

        assertEq(stock.balanceOf(bob), 10e18);
        assertEq(stock.balanceOfUI(bob), 15e18);
    }

    function testFuzz_ConversionRoundTripNeverExceedsInput(uint256 raw, uint256 multiplier) public {
        raw = bound(raw, 0, 1e36);
        multiplier = bound(multiplier, 1, 1e24);
        uint256 at = block.timestamp + 1;
        vm.prank(owner);
        stock.setUIMultiplier(multiplier, at);
        vm.warp(at);

        // Integer division truncates, so a round trip can only lose dust, never create value.
        assertLe(stock.fromUIAmount(stock.toUIAmount(raw)), raw);
    }
}
