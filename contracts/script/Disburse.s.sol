// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Fmt} from "../test/utils/Fmt.sol";
import {Parse} from "./utils/Parse.sol";

/// @notice Tops up the bot and noise-trader wallets with native ETH from the deployer, on the
///         chain selected by --rpc-url. "Top up" = send only what is missing to reach the target,
///         so re-running is safe and never over-sends.
/// @dev Env:
///   DEPLOYER_PRIVATE_KEY, BOT_PRIVATE_KEY, NOISE_TRADER_PRIVATE_KEY   (required)
///   DISBURSE_TARGET_ETH        target balance per recipient   (default "0.02")
///   DEPLOYER_MIN_RESERVE_ETH   deployer keeps at least this   (default "0.01")
///
///   Dry run (simulation only):  forge script script/Disburse.s.sol --rpc-url base_sepolia
///   Send for real:              forge script script/Disburse.s.sol --rpc-url base_sepolia --broadcast
contract Disburse is Script {
    function run() external {
        uint256 deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        address deployer = vm.addr(deployerKey);
        uint256 target = _ethEnv("DISBURSE_TARGET_ETH", "0.02");
        uint256 reserve = _ethEnv("DEPLOYER_MIN_RESERVE_ETH", "0.01");

        string[2] memory names = ["bot", "noise-trader"];
        address[2] memory recipients =
            [vm.addr(vm.envUint("BOT_PRIVATE_KEY")), vm.addr(vm.envUint("NOISE_TRADER_PRIVATE_KEY"))];

        uint256[2] memory need;
        uint256 total;
        for (uint256 i; i < 2; i++) {
            require(recipients[i] != deployer, string.concat(names[i], " uses the same key as the deployer"));
            uint256 bal = recipients[i].balance;
            need[i] = bal < target ? target - bal : 0;
            total += need[i];
        }

        console.log("");
        console.log("==============================================================");
        console.log(string.concat(" Disburse ETH | chain id ", vm.toString(block.chainid)));
        console.log("==============================================================");
        _kv("Deployer", vm.toString(deployer));
        _kv("Deployer balance", _eth(deployer.balance));
        _kv("Target per wallet", _eth(target));
        _kv("Deployer reserve", _eth(reserve));
        console.log("--------------------------------------------------------------");
        for (uint256 i; i < 2; i++) {
            _kv(
                names[i],
                string.concat(
                    _eth(recipients[i].balance), "  ->  send ", need[i] == 0 ? "nothing (funded)" : _eth(need[i])
                )
            );
        }
        _kv("Total to send", _eth(total));

        if (total == 0) {
            console.log("  All wallets already at or above target. Nothing to do.");
            return;
        }
        require(
            deployer.balance >= total + reserve,
            string.concat(
                "Deployer balance too low: has ",
                _eth(deployer.balance),
                ", needs ",
                _eth(total),
                " + reserve ",
                _eth(reserve)
            )
        );

        vm.startBroadcast(deployerKey);
        for (uint256 i; i < 2; i++) {
            if (need[i] == 0) continue;
            (bool ok,) = payable(recipients[i]).call{value: need[i]}("");
            require(ok, string.concat("transfer to ", names[i], " failed"));
        }
        vm.stopBroadcast();

        console.log("--------------------------------------------------------------");
        for (uint256 i; i < 2; i++) {
            _kv(string.concat(names[i], " after"), _eth(recipients[i].balance));
        }
        _kv("Deployer after", string.concat(_eth(deployer.balance), " (before gas)"));
    }

    // ------------------------------------------------------------------

    function _kv(string memory k, string memory v) internal pure {
        console.log(string.concat("  ", Fmt.padRight(k, 22), v));
    }

    function _eth(uint256 wei_) internal pure returns (string memory) {
        return string.concat(Fmt.units(wei_, 18, 6), " ETH");
    }

    /// @dev Reads a decimal ETH amount like "0.02" from env (falls back to `fallbackValue`).
    function _ethEnv(string memory name, string memory fallbackValue) internal view returns (uint256) {
        string memory s = vm.envOr(name, fallbackValue);
        if (bytes(s).length == 0) s = fallbackValue;
        return Parse.decimal(s, 18);
    }
}
