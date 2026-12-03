// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {MockOracle} from "../src/MockOracle.sol";

contract MockOracleTest is Test {
    MockOracle oracle;
    address owner = makeAddr("owner");

    function setUp() public {
        vm.warp(1_000_000);
        oracle = new MockOracle("mNVDA / USD", 8, 180e8, owner);
    }

    function test_InitialRound() public view {
        (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound) =
            oracle.latestRoundData();
        assertEq(roundId, 1);
        assertEq(answer, 180e8);
        assertEq(startedAt, 1_000_000);
        assertEq(updatedAt, 1_000_000);
        assertEq(answeredInRound, 1);
        assertEq(oracle.decimals(), 8);
        assertEq(oracle.description(), "mNVDA / USD");
    }

    function test_SetPriceAdvancesRoundAndTimestamp() public {
        vm.warp(1_000_500);
        vm.prank(owner);
        oracle.setPrice(190e8);
        (uint80 roundId, int256 answer,, uint256 updatedAt,) = oracle.latestRoundData();
        assertEq(roundId, 2);
        assertEq(answer, 190e8);
        assertEq(updatedAt, 1_000_500);
    }

    function test_RevertWhen_NonPositivePrice() public {
        vm.prank(owner);
        vm.expectRevert(MockOracle.InvalidPrice.selector);
        oracle.setPrice(0);
    }

    function test_RevertWhen_NonOwnerSetsPrice() public {
        address alice = makeAddr("alice");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        oracle.setPrice(1);
    }
}
