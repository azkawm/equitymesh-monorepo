// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";

import {DeploymentLib} from "./utils/DeploymentLib.sol";

/// @notice Emergency switch: pauses or resumes swaps on this chain's EquityMeshHook, i.e. ALL stock pools on the chain (liquidity removal
///         is never blocked). Used to demo / test how the bot handles a paused venue.
///
///   PAUSED=true  forge script script/SetPaused.s.sol --rpc-url base_sepolia --broadcast
///   PAUSED=false forge script script/SetPaused.s.sol --rpc-url base_sepolia --broadcast
///   (Ethereum Sepolia: add --slow --skip-simulation)
///
/// Signed by DEPLOYER_PRIVATE_KEY (the hook owner).
contract SetPaused is Script {
    function run() external {
        DeploymentLib.Deployment memory d = DeploymentLib.load(block.chainid); // the hook is shared by every pool
        bool paused = vm.envBool("PAUSED");
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        require(d.hook.owner() == vm.addr(deployerKey), "DEPLOYER_PRIVATE_KEY is not the hook owner");

        bool before = d.hook.paused();
        if (before != paused) {
            vm.startBroadcast(deployerKey);
            d.hook.setPaused(paused);
            vm.stopBroadcast();
        }

        console.log("");
        console.log(string.concat(" Hook pause | ", d.chainName, " (", vm.toString(block.chainid), ")"));
        console.log(string.concat("  hook     ", vm.toString(address(d.hook))));
        console.log(string.concat("  paused   ", before ? "true" : "false", " -> ", paused ? "true" : "false", before == paused ? "  (unchanged, nothing sent)" : ""));
    }
}
