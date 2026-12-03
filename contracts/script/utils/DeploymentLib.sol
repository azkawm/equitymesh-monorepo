// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm} from "forge-std/Vm.sol";
import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";

import {MockUSDT} from "../../src/MockUSDT.sol";
import {MockStock8056} from "../../src/MockStock8056.sol";
import {MockOracle} from "../../src/MockOracle.sol";
import {EquityMeshHook} from "../../src/EquityMeshHook.sol";
import {EquityMeshRouter} from "../../src/EquityMeshRouter.sol";
import {IV4Quoter} from "../../test/fork/IV4Quoter.sol";

/// @notice Reads and writes deployments/<chainId>.json (DeployEquityMesh.s.sol / AddStock.s.sol).
///
/// One file per chain: the shared contracts (quote token, ETH oracle, hook, router) plus one entry
/// per stock under `stocks.<TICKER>` (stock token, its oracle and its pool). `tickers` keeps the
/// order in which the stocks were added. Schema version 3 (v2 was the single-stock mIDR layout).
library DeploymentLib {
    using PoolIdLibrary for PoolKey;

    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 internal constant SCHEMA_VERSION = 3;

    struct Stock {
        string ticker; // price API key, e.g. "NVDA"
        MockStock8056 token;
        MockOracle oracle;
        PoolKey key;
        bool stockIsCurrency0;
        uint256 addedAtBlock;
    }

    struct Deployment {
        uint256 chainId;
        string chainName;
        string rpcAlias;
        uint256 deployedAtBlock;
        address deployer;
        address bot;
        address noiseTrader;
        IPoolManager poolManager;
        IV4Quoter quoter;
        address stateView;
        MockUSDT quoteToken;
        MockOracle ethOracle;
        EquityMeshHook hook;
        EquityMeshRouter router;
        uint24 lpFee;
        int24 tickSpacing;
        Stock[] stocks;
    }

    // ------------------------------------------------------------------
    // Read
    // ------------------------------------------------------------------

    function load(uint256 chainId) internal view returns (Deployment memory d) {
        string memory json = vm.readFile(path(chainId, true));
        require(
            vm.keyExistsJson(json, ".schemaVersion") && vm.parseJsonUint(json, ".schemaVersion") == SCHEMA_VERSION,
            "DeploymentLib: old deployment file (not schema 3); redeploy with DeployEquityMesh.s.sol"
        );
        d.chainId = vm.parseJsonUint(json, ".chainId");
        require(d.chainId == chainId, "DeploymentLib: chain id mismatch");
        d.chainName = vm.parseJsonString(json, ".chainName");
        d.rpcAlias = vm.parseJsonString(json, ".rpcAlias");
        d.deployedAtBlock = vm.parseJsonUint(json, ".deployedAtBlock");
        d.deployer = vm.parseJsonAddress(json, ".deployer");
        d.bot = vm.parseJsonAddress(json, ".bot");
        d.noiseTrader = vm.parseJsonAddress(json, ".noiseTrader");
        d.poolManager = IPoolManager(vm.parseJsonAddress(json, ".poolManager"));
        d.quoter = IV4Quoter(vm.parseJsonAddress(json, ".quoter"));
        d.stateView = vm.parseJsonAddress(json, ".stateView");
        d.quoteToken = MockUSDT(vm.parseJsonAddress(json, ".quoteToken"));
        d.ethOracle = MockOracle(vm.parseJsonAddress(json, ".ethOracle"));
        d.hook = EquityMeshHook(vm.parseJsonAddress(json, ".hook"));
        d.router = EquityMeshRouter(vm.parseJsonAddress(json, ".router"));
        d.lpFee = uint24(vm.parseJsonUint(json, ".lpFee"));
        d.tickSpacing = int24(vm.parseJsonInt(json, ".tickSpacing"));

        string[] memory tickers = vm.parseJsonStringArray(json, ".tickers");
        d.stocks = new Stock[](tickers.length);
        for (uint256 i; i < tickers.length; i++) {
            d.stocks[i] = _loadStock(json, tickers[i], d);
        }
    }

    function _loadStock(string memory json, string memory ticker, Deployment memory d)
        private
        pure
        returns (Stock memory s)
    {
        string memory p = string.concat(".stocks.", ticker);
        s.ticker = ticker;
        s.token = MockStock8056(vm.parseJsonAddress(json, string.concat(p, ".stockToken")));
        s.oracle = MockOracle(vm.parseJsonAddress(json, string.concat(p, ".stockOracle")));
        s.stockIsCurrency0 = vm.parseJsonBool(json, string.concat(p, ".stockIsCurrency0"));
        s.addedAtBlock = vm.parseJsonUint(json, string.concat(p, ".addedAtBlock"));
        s.key = poolKey(d, address(s.token));
        require(
            PoolId.unwrap(s.key.toId()) == vm.parseJsonBytes32(json, string.concat(p, ".poolId")),
            "DeploymentLib: poolId does not match the pool key"
        );
    }

    /// @notice The stock named by env STOCK (e.g. STOCK=AAPL), or the first one when STOCK is unset.
    function selected(Deployment memory d) internal view returns (Stock memory) {
        require(d.stocks.length > 0, "DeploymentLib: no stocks deployed on this chain");
        string memory ticker = vm.envOr("STOCK", string(""));
        if (bytes(ticker).length == 0) return d.stocks[0];
        return stock(d, ticker);
    }

    function stock(Deployment memory d, string memory ticker) internal pure returns (Stock memory) {
        (bool found, uint256 i) = indexOf(d, ticker);
        require(found, string.concat("DeploymentLib: stock ", ticker, " is not deployed on this chain"));
        return d.stocks[i];
    }

    function indexOf(Deployment memory d, string memory ticker) internal pure returns (bool, uint256) {
        for (uint256 i; i < d.stocks.length; i++) {
            if (keccak256(bytes(d.stocks[i].ticker)) == keccak256(bytes(ticker))) return (true, i);
        }
        return (false, 0);
    }

    /// @notice One stock's pool plus the shared contracts, for scripts that work on a single pool.
    struct Market {
        uint256 chainId;
        string chainName;
        string ticker;
        address deployer;
        address bot;
        address noiseTrader;
        IPoolManager poolManager;
        IV4Quoter quoter;
        MockUSDT quoteToken;
        MockStock8056 stock;
        MockOracle stockOracle;
        MockOracle ethOracle;
        EquityMeshHook hook;
        EquityMeshRouter router;
        PoolKey key;
        bool stockIsCurrency0;
    }

    /// @notice The pool of the stock named by env STOCK (default: the first stock) on `chainId`.
    function loadMarket(uint256 chainId) internal view returns (Market memory m) {
        Deployment memory d = load(chainId);
        Stock memory s = selected(d);
        m.chainId = d.chainId;
        m.chainName = d.chainName;
        m.ticker = s.ticker;
        m.deployer = d.deployer;
        m.bot = d.bot;
        m.noiseTrader = d.noiseTrader;
        m.poolManager = d.poolManager;
        m.quoter = d.quoter;
        m.quoteToken = d.quoteToken;
        m.stock = s.token;
        m.stockOracle = s.oracle;
        m.ethOracle = d.ethOracle;
        m.hook = d.hook;
        m.router = d.router;
        m.key = s.key;
        m.stockIsCurrency0 = s.stockIsCurrency0;
    }

    // ------------------------------------------------------------------
    // Build / write
    // ------------------------------------------------------------------

    /// @notice Pool key of `stockToken` against the deployment's quote token (shared fee, spacing, hook).
    function poolKey(Deployment memory d, address stockToken) internal pure returns (PoolKey memory) {
        bool stockIs0 = stockToken < address(d.quoteToken);
        return PoolKey({
            currency0: Currency.wrap(stockIs0 ? stockToken : address(d.quoteToken)),
            currency1: Currency.wrap(stockIs0 ? address(d.quoteToken) : stockToken),
            fee: d.lpFee,
            tickSpacing: d.tickSpacing,
            hooks: IHooks(address(d.hook))
        });
    }

    /// @notice Returns `d` with `s` appended (memory arrays cannot grow in place).
    function withStock(Deployment memory d, Stock memory s) internal pure returns (Deployment memory) {
        Stock[] memory next = new Stock[](d.stocks.length + 1);
        for (uint256 i; i < d.stocks.length; i++) {
            next[i] = d.stocks[i];
        }
        next[d.stocks.length] = s;
        d.stocks = next;
        return d;
    }

    /// @notice deployments/<chainId>.json for a broadcast, deployments/dry-run/<chainId>.json for a simulation.
    function path(uint256 chainId, bool live) internal pure returns (string memory) {
        return string.concat(live ? "deployments/" : "deployments/dry-run/", vm.toString(chainId), ".json");
    }

    function write(Deployment memory d, bool live) internal returns (string memory file) {
        string memory stocksJson = "{}";
        string[] memory tickers = new string[](d.stocks.length);
        for (uint256 i; i < d.stocks.length; i++) {
            tickers[i] = d.stocks[i].ticker;
            stocksJson = vm.serializeString("stocks", d.stocks[i].ticker, _stockJson(d.stocks[i]));
        }

        string memory o = "deployment";
        vm.serializeUint(o, "schemaVersion", SCHEMA_VERSION);
        vm.serializeUint(o, "chainId", d.chainId);
        vm.serializeString(o, "chainName", d.chainName);
        vm.serializeString(o, "rpcAlias", d.rpcAlias);
        vm.serializeUint(o, "deployedAtBlock", d.deployedAtBlock);
        vm.serializeAddress(o, "deployer", d.deployer);
        vm.serializeAddress(o, "bot", d.bot);
        vm.serializeAddress(o, "noiseTrader", d.noiseTrader);
        vm.serializeAddress(o, "poolManager", address(d.poolManager));
        vm.serializeAddress(o, "quoter", address(d.quoter));
        vm.serializeAddress(o, "stateView", d.stateView);
        vm.serializeAddress(o, "quoteToken", address(d.quoteToken));
        vm.serializeString(o, "quoteSymbol", d.quoteToken.symbol());
        vm.serializeUint(o, "quoteDecimals", d.quoteToken.decimals());
        vm.serializeAddress(o, "ethOracle", address(d.ethOracle));
        vm.serializeAddress(o, "hook", address(d.hook));
        vm.serializeAddress(o, "router", address(d.router));
        vm.serializeUint(o, "lpFee", d.lpFee);
        vm.serializeInt(o, "tickSpacing", d.tickSpacing);
        vm.serializeString(o, "tickers", tickers);
        string memory json = vm.serializeString(o, "stocks", stocksJson);

        file = path(d.chainId, live);
        vm.createDir(live ? "deployments" : "deployments/dry-run", true);
        vm.writeJson(json, file);
    }

    function _stockJson(Stock memory s) private returns (string memory) {
        string memory o = string.concat("stock-", s.ticker);
        vm.serializeString(o, "ticker", s.ticker);
        vm.serializeAddress(o, "stockToken", address(s.token));
        vm.serializeString(o, "stockSymbol", s.token.symbol());
        vm.serializeUint(o, "stockDecimals", s.token.decimals());
        vm.serializeAddress(o, "stockOracle", address(s.oracle));
        vm.serializeBytes32(o, "poolId", PoolId.unwrap(s.key.toId()));
        vm.serializeAddress(o, "currency0", Currency.unwrap(s.key.currency0));
        vm.serializeAddress(o, "currency1", Currency.unwrap(s.key.currency1));
        vm.serializeUint(o, "addedAtBlock", s.addedAtBlock);
        return vm.serializeBool(o, "stockIsCurrency0", s.stockIsCurrency0);
    }
}
