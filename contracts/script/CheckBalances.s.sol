// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Chains} from "./utils/Chains.sol";
import {Fmt} from "../test/utils/Fmt.sol";

/// @notice Read-only: prints the native ETH balance of every project wallet on every chain in Chains.all().
/// @dev Wallet addresses are derived from the private keys in .env (keys are never printed).
///   forge script script/CheckBalances.s.sol
contract CheckBalances is Script {
    uint256 internal constant LOW_BALANCE = 0.005 ether;
    uint256 internal constant COL = 18;

    function run() external {
        (string[3] memory names, address[3] memory wallets) = _wallets();
        Chains.Chain[] memory chains = Chains.all();
        uint256[3][] memory bal = new uint256[3][](chains.length); // [chain][wallet]

        for (uint256 c; c < chains.length; c++) {
            vm.createSelectFork(_rpcUrl(chains[c]));
            require(block.chainid == chains[c].chainId, string.concat(chains[c].name, ": wrong chain id"));
            for (uint256 w; w < wallets.length; w++) {
                bal[c][w] = wallets[w] == address(0) ? 0 : wallets[w].balance;
            }
        }

        string memory header = string.concat("  ", Fmt.padRight("Wallet", 14), Fmt.padRight("Address", 44));
        for (uint256 c; c < chains.length; c++) {
            header = string.concat(header, Fmt.padLeft(chains[c].name, COL));
        }

        console.log("");
        console.log(" EquityMesh wallet balances (native ETH)");
        console.log("------------------------------------------------------------------------------------");
        console.log(header);
        console.log("------------------------------------------------------------------------------------");
        for (uint256 w; w < wallets.length; w++) {
            if (wallets[w] == address(0)) {
                console.log(string.concat("  ", Fmt.padRight(names[w], 14), "(private key not set in .env)"));
                continue;
            }
            string memory row =
                string.concat("  ", Fmt.padRight(names[w], 14), Fmt.padRight(vm.toString(wallets[w]), 44));
            for (uint256 c; c < chains.length; c++) {
                row = string.concat(row, Fmt.padLeft(_eth(bal[c][w]), COL));
            }
            console.log(row);
        }
        console.log("------------------------------------------------------------------------------------");
        console.log("  * = below 0.005 ETH (top up with script/Disburse.s.sol or a faucet)");
    }

    function _wallets() internal view returns (string[3] memory names, address[3] memory wallets) {
        names = ["deployer", "bot", "noise-trader"];
        string[3] memory envs = ["DEPLOYER_PRIVATE_KEY", "BOT_PRIVATE_KEY", "NOISE_TRADER_PRIVATE_KEY"];
        for (uint256 i; i < 3; i++) {
            uint256 key = vm.envOr(envs[i], uint256(0));
            wallets[i] = key == 0 ? address(0) : vm.addr(key);
        }
    }

    function _rpcUrl(Chains.Chain memory c) internal view returns (string memory url) {
        url = vm.envOr(c.rpcEnv, string(""));
        if (bytes(url).length == 0) url = c.rpcDefault;
    }

    function _eth(uint256 wei_) internal pure returns (string memory) {
        return string.concat(Fmt.units(wei_, 18, 4), wei_ < LOW_BALANCE ? "*" : " ");
    }
}
