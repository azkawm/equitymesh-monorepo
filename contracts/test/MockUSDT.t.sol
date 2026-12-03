// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MockUSDT} from "../src/MockUSDT.sol";

contract MockUSDTTest is Test {
    MockUSDT usdt;
    address owner = makeAddr("owner");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        usdt = new MockUSDT(owner);
    }

    function test_Metadata() public view {
        assertEq(usdt.name(), "Mock USDT");
        assertEq(usdt.symbol(), "mUSDT");
        assertEq(usdt.decimals(), 6);
        assertEq(usdt.owner(), owner);
    }

    function test_OwnerCanMint() public {
        vm.prank(owner);
        usdt.mint(alice, 1_000_000e6);
        assertEq(usdt.balanceOf(alice), 1_000_000e6);
        assertEq(usdt.totalSupply(), 1_000_000e6);
    }

    function test_RevertWhen_NonOwnerMints() public {
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        usdt.mint(alice, 1);
    }

    function test_Transfer() public {
        vm.prank(owner);
        usdt.mint(alice, 100_000e6);
        vm.prank(alice);
        usdt.transfer(bob, 40_000e6);
        assertEq(usdt.balanceOf(alice), 60_000e6);
        assertEq(usdt.balanceOf(bob), 40_000e6);
    }
}
