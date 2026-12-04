// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {StockUIMultiplier} from "../src/StockUIMultiplier.sol";
import {ScaledUIMultiplier} from "../src/ScaledUIMultiplier.sol";

/// @dev Stands in for an HTS token: a plain ERC-20 with 8 decimals and no ERC-8056 support.
contract PlainStock is ERC20 {
    constructor() ERC20("Mock NVDA", "mNVDA") {}

    function decimals() public pure override returns (uint8) {
        return 8;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract StockUIMultiplierTest is Test {
    bytes4 constant ID_SCALED_UI_AMOUNT = 0xa60bf13d;
    bytes4 constant ID_NEW_UI_MULTIPLIER = 0x4bd27648;
    bytes4 constant ID_CONVERSION = 0x57854fc3;
    bytes4 constant ID_BALANCES = 0xd890fd71;

    PlainStock token;
    StockUIMultiplier ui;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");

    function setUp() public {
        vm.warp(1_000_000);
        token = new PlainStock();
        ui = new StockUIMultiplier(IERC20(address(token)), owner);
        token.mint(alice, 150e8);
    }

    function test_StartsAtOneAndReadsTheTokensBalances() public view {
        assertEq(address(ui.token()), address(token));
        assertEq(ui.uiMultiplier(), 1e18);
        assertEq(ui.balanceOfUI(alice), 150e8);
        assertEq(ui.totalSupplyUI(), 150e8);
    }

    function test_SplitScalesUIBalancesOnlyFromEffectiveTime() public {
        vm.prank(owner);
        ui.setUIMultiplier(2e18, block.timestamp + 100); // 2-for-1 split
        assertEq(ui.balanceOfUI(alice), 150e8, "before effective time");
        assertEq(ui.newUIMultiplier(), 2e18);
        assertEq(ui.effectiveAt(), block.timestamp + 100);

        vm.warp(block.timestamp + 100);
        assertEq(ui.uiMultiplier(), 2e18);
        assertEq(ui.balanceOfUI(alice), 300e8);
        assertEq(ui.fromUIAmount(300e8), 150e8);
        assertEq(token.balanceOf(alice), 150e8, "raw balance unchanged");
    }

    function test_CancelRestoresCurrentMultiplier() public {
        vm.startPrank(owner);
        ui.setUIMultiplier(3e18, block.timestamp + 50);
        ui.cancelUIMultiplierUpdate();
        vm.stopPrank();
        assertEq(ui.newUIMultiplier(), 1e18);
        assertEq(ui.effectiveAt(), 0);
        vm.warp(block.timestamp + 60);
        assertEq(ui.uiMultiplier(), 1e18);
    }

    function test_OnlyOwnerAndInputChecks() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vm.prank(alice);
        ui.setUIMultiplier(2e18, block.timestamp + 1);

        vm.startPrank(owner);
        vm.expectRevert(ScaledUIMultiplier.InvalidMultiplier.selector);
        ui.setUIMultiplier(0, block.timestamp + 1);
        vm.expectRevert(ScaledUIMultiplier.EffectiveAtNotInFuture.selector);
        ui.setUIMultiplier(2e18, block.timestamp);
        vm.expectRevert(ScaledUIMultiplier.NoPendingUpdate.selector);
        ui.cancelUIMultiplierUpdate();
        vm.stopPrank();

        vm.expectRevert(StockUIMultiplier.ZeroToken.selector);
        new StockUIMultiplier(IERC20(address(0)), owner);
    }

    function test_SupportsTheERC8056Interfaces() public view {
        assertTrue(ui.supportsInterface(ID_SCALED_UI_AMOUNT));
        assertTrue(ui.supportsInterface(ID_NEW_UI_MULTIPLIER));
        assertTrue(ui.supportsInterface(ID_CONVERSION));
        assertTrue(ui.supportsInterface(ID_BALANCES));
        assertFalse(ui.supportsInterface(0xdeadbeef));
    }
}
