// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {DeployEquityMesh} from "./DeployEquityMesh.s.sol";
import {DeploymentLib} from "./utils/DeploymentLib.sol";

/// @notice Adds stocks to the EXISTING deployment on this chain (deployments/<chainId>.json): per stock
///         a MockStock8056 "m<TICKER>", its MockOracle, a pool on the shared hook against the shared
///         mUSDT, liquidity, swap limits, inventory and approvals (same steps as DeployEquityMesh).
///         The shared contracts (mUSDT, hook, router) and the existing pools are not touched.
///
///   STOCKS=AAPL,MSFT PRICE_AAPL=232.10 PRICE_MSFT=505.40 forge script script/AddStock.s.sol --rpc-url base_sepolia
///   ... --broadcast        (Ethereum Sepolia: add --slow --skip-simulation)
///
/// The dry run writes deployments/dry-run/<chainId>.json; the broadcast updates deployments/<chainId>.json.
contract AddStock is DeployEquityMesh {
    function run() external override {
        _loadConfig();
        _readStockConfig();
        DeploymentLib.Deployment memory d = DeploymentLib.load(block.chainid);
        require(d.deployer == vm.addr(deployerKey), "DEPLOYER_PRIVATE_KEY is not this deployment's deployer");
        require(d.bot == vm.addr(botKey), "BOT_PRIVATE_KEY does not match this deployment's bot");
        require(d.noiseTrader == vm.addr(noiseKey), "NOISE_TRADER_PRIVATE_KEY does not match this deployment's noise trader");
        require(d.hook.owner() == d.deployer && d.quoteToken.owner() == d.deployer, "deployer does not own the hook / quote token");

        d = _addNewStocks(d);
        _logSummary(d);
        _write(d);
    }
}
