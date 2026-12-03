// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";

import {MockOracle} from "../src/MockOracle.sol";
import {Fmt} from "../test/utils/Fmt.sol";
import {DeploymentLib} from "./utils/DeploymentLib.sol";
import {Parse} from "./utils/Parse.sol";

/// @notice Oracle heartbeat: re-posts this chain's MockOracle prices (every stock, e.g. mNVDA / USD,
///         plus ETH / USD) so their age resets to 0. Only needed when the bot runs with
///         PRICE_SOURCE=onchain (the risk engine rejects on-chain oracles older than 1 hour); by default
///         the bot reads stock prices from the price API and only the ETH price from chain.
///
///   Re-post all current prices:  forge script script/RefreshOracle.s.sol --rpc-url base_sepolia --broadcast
///   Set one stock's price:       STOCK=NVDA ORACLE_PRICE=183.5 forge script script/RefreshOracle.s.sol ...
///   Set the ETH price:           ETH_PRICE=3100 ...
///
/// Prices are in USD. Signed by DEPLOYER_PRIVATE_KEY (the oracle owner). The bot never needs this key.
/// A new price must be within +/-20% of the current one (guards against typos).
contract RefreshOracle is Script {
    uint256 internal constant MAX_CHANGE_BPS = 2_000;

    function run() external {
        DeploymentLib.Deployment memory d = DeploymentLib.load(block.chainid);
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);
        string memory target = vm.envOr("STOCK", string(""));
        string memory newPrice = vm.envOr("ORACLE_PRICE", string(""));
        require(bytes(newPrice).length == 0 || bytes(target).length > 0, "ORACLE_PRICE needs STOCK=<TICKER>");
        if (bytes(target).length > 0) DeploymentLib.stock(d, target); // reverts on an unknown ticker

        console.log("");
        console.log(string.concat(" Oracle refresh | ", d.chainName, " (", vm.toString(block.chainid), ")"));
        console.log("--------------------------------------------------------------");
        for (uint256 i; i < d.stocks.length; i++) {
            bool isTarget = keccak256(bytes(d.stocks[i].ticker)) == keccak256(bytes(target));
            _refresh(d.stocks[i].oracle, isTarget ? newPrice : "", deployer, deployerKey);
        }
        _refresh(d.ethOracle, vm.envOr("ETH_PRICE", string("")), deployer, deployerKey);
    }

    function _refresh(MockOracle oracle, string memory newPrice, address deployer, uint256 key) internal {
        require(oracle.owner() == deployer, string.concat("DEPLOYER_PRIVATE_KEY does not own ", oracle.description()));
        (, int256 current,, uint256 updatedAt,) = oracle.latestRoundData();
        uint256 age = block.timestamp - updatedAt;

        int256 next = current;
        if (bytes(newPrice).length > 0) {
            next = int256(Parse.decimal(newPrice, oracle.decimals()));
            uint256 diff = next > current ? uint256(next - current) : uint256(current - next);
            require(diff * 10_000 <= uint256(current) * MAX_CHANGE_BPS, "new price is more than 20% from the current one");
        }

        vm.startBroadcast(key);
        oracle.setPrice(next);
        vm.stopBroadcast();

        console.log(
            string.concat(
                "  ",
                Fmt.padRight(oracle.description(), 15),
                Fmt.units(uint256(current), oracle.decimals(), 4),
                "  age ",
                Fmt.commas(age),
                "s  ->  ",
                Fmt.units(uint256(next), oracle.decimals(), 4),
                "  age 0s"
            )
        );
    }
}
