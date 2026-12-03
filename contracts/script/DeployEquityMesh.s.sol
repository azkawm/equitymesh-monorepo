// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";

import {MockUSDT} from "../src/MockUSDT.sol";
import {MockStock8056} from "../src/MockStock8056.sol";
import {MockOracle} from "../src/MockOracle.sol";
import {EquityMeshHook} from "../src/EquityMeshHook.sol";
import {EquityMeshRouter} from "../src/EquityMeshRouter.sol";
import {IV4Quoter} from "../test/fork/IV4Quoter.sol";
import {Chains} from "./utils/Chains.sol";
import {DeploymentLib} from "./utils/DeploymentLib.sol";
import {HookMiner} from "./utils/HookMiner.sol";
import {Parse} from "./utils/Parse.sol";
import {PriceMath} from "./utils/PriceMath.sol";
import {Fmt} from "../test/utils/Fmt.sol";

/// @notice Deploys the full EquityMesh stack to ONE chain (the one selected by --rpc-url):
///   shared:     MockUSDT (quote), ETH / USD MockOracle, EquityMeshHook (CREATE2), EquityMeshRouter
///   per stock:  MockStock8056 "m<TICKER>", <TICKER> / USD MockOracle, a hooked stock/mUSDT v4 pool at
///               the given price, owner-only full-range liquidity, hook swap limits, starting inventory
///               and router approvals for the bot and noise-trader wallets.
///
///   STOCKS     comma-separated tickers (price API keys), default "NVDA", e.g. STOCKS=NVDA,AAPL
///   PRICE_<T>  starting price in USD for each ticker, required, e.g. PRICE_NVDA=181.25
///
///   Dry run:   STOCKS=NVDA PRICE_NVDA=181.25 forge script script/DeployEquityMesh.s.sol --rpc-url base_sepolia
///   Deploy:    ... --broadcast        (Ethereum Sepolia: add --slow --skip-simulation)
///
/// Add stocks to an existing deployment later with script/AddStock.s.sol (same env vars).
/// Output: deployments/<chainId>.json (broadcast) or deployments/dry-run/<chainId>.json (dry run).
/// Re-running deploys a fresh, independent set of contracts and overwrites the JSON.
contract DeployEquityMesh is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    // ---- market config (prices: USD per unit, 8 decimals) ----
    string internal constant QUOTE_CCY = "USD";
    int256 internal constant ETH_PRICE_E8 = 3_000e8; // placeholder ETH / USD, used for gas costs
    uint24 internal constant LP_FEE = 3_000; // 0.30%
    int24 internal constant TICK_SPACING = 60;
    uint256 internal constant POOL_DEPTH_QUOTE = 500_000 * PriceMath.QUOTE_UNIT; // $500k per side, per pool

    // ---- hook policy (per pool) ----
    uint160 internal constant HOOK_FLAGS =
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG;
    uint256 internal constant HOOK_MAX_QUOTE_PER_SWAP = 25_000 * PriceMath.QUOTE_UNIT; // $25k
    // stock-side limit: the same $25k at the starting price, +10% so the stock leg of a max-size trade fits

    // ---- starting inventory per wallet (bot, noise trader), per stock added ----
    uint256 internal constant INVENTORY_QUOTE = 100_000 * PriceMath.QUOTE_UNIT; // $100k mUSDT
    uint256 internal constant INVENTORY_STOCK_VALUE = 100_000 * PriceMath.QUOTE_UNIT; // $100k worth of the stock

    // ---- post-deploy self-check (simulated only) ----
    uint256 internal constant SELF_CHECK_QUOTE_IN = 1_000 * PriceMath.QUOTE_UNIT; // $1k
    bytes32 internal constant SELF_CHECK_TAG = bytes32("equitymesh-deploy-check");

    // ---- state ----
    uint256 internal deployerKey;
    uint256 internal botKey;
    uint256 internal noiseKey;
    string[] internal newTickers;
    uint256[] internal newPrices;

    function run() external virtual {
        Chains.Chain memory chain = _loadConfig();
        _readStockConfig();

        DeploymentLib.Deployment memory d;
        d.chainId = block.chainid;
        d.chainName = chain.name;
        d.rpcAlias = chain.rpcAlias;
        d.deployedAtBlock = block.number;
        d.deployer = vm.addr(deployerKey);
        d.bot = vm.addr(botKey);
        d.noiseTrader = vm.addr(noiseKey);
        d.poolManager = IPoolManager(chain.poolManager);
        d.quoter = IV4Quoter(chain.quoter);
        d.stateView = chain.stateView;
        d.lpFee = LP_FEE;
        d.tickSpacing = TICK_SPACING;

        vm.startBroadcast(deployerKey);
        d.quoteToken = new MockUSDT(d.deployer);
        d.ethOracle = new MockOracle(string.concat("ETH / ", QUOTE_CCY), 8, ETH_PRICE_E8, d.deployer);
        require(d.quoteToken.decimals() == PriceMath.QUOTE_DECIMALS, "quote decimals do not match PriceMath");
        d.hook = _deployHook(chain.poolManager, d.deployer);
        d.router = new EquityMeshRouter(d.poolManager, d.deployer);
        d.quoteToken.approve(address(d.router), type(uint256).max);
        vm.stopBroadcast();

        _approveFrom(botKey, address(d.quoteToken), address(d.router));
        _approveFrom(noiseKey, address(d.quoteToken), address(d.router));

        d = _addNewStocks(d);
        _logSummary(d);
        _write(d);
    }

    // ------------------------------------------------------------------
    // Steps (shared with AddStock.s.sol)
    // ------------------------------------------------------------------

    function _loadConfig() internal returns (Chains.Chain memory chain) {
        chain = Chains.byId(block.chainid);
        deployerKey = vm.envUint("DEPLOYER_PRIVATE_KEY");
        botKey = vm.envUint("BOT_PRIVATE_KEY");
        noiseKey = vm.envUint("NOISE_TRADER_PRIVATE_KEY");
        require(chain.poolManager.code.length > 0, "PoolManager not deployed on this chain");
        require(CREATE2_FACTORY.code.length > 0, "CREATE2 factory missing on this chain");
    }

    /// @dev STOCKS=NVDA,AAPL + PRICE_NVDA=..., PRICE_AAPL=... -> newTickers / newPrices.
    function _readStockConfig() internal {
        string[] memory def = new string[](1);
        def[0] = "NVDA";
        string[] memory tickers = vm.envOr("STOCKS", ",", def);
        require(tickers.length > 0, "STOCKS is empty");
        for (uint256 i; i < tickers.length; i++) {
            string memory t = tickers[i];
            _requireTicker(t);
            for (uint256 j; j < i; j++) {
                require(keccak256(bytes(tickers[j])) != keccak256(bytes(t)), string.concat("STOCKS lists ", t, " twice"));
            }
            string memory priceEnv = string.concat("PRICE_", t);
            string memory price = vm.envOr(priceEnv, string(""));
            require(bytes(price).length > 0, string.concat(priceEnv, " is not set (starting price in USD, e.g. 181.25)"));
            uint256 priceE8 = Parse.decimal(price, 8);
            require(priceE8 > 0, string.concat(priceEnv, " must be positive"));
            newTickers.push(t);
            newPrices.push(priceE8);
        }
    }

    /// @dev Tickers are price API keys and become token symbols ("m" + ticker): A-Z and 0-9, 1 to 8 characters.
    function _requireTicker(string memory t) internal pure {
        bytes memory b = bytes(t);
        require(b.length > 0 && b.length <= 8, string.concat("bad ticker '", t, "' (1-8 characters)"));
        for (uint256 i; i < b.length; i++) {
            require(
                (b[i] >= "A" && b[i] <= "Z") || (b[i] >= "0" && b[i] <= "9"),
                string.concat("bad ticker '", t, "' (use A-Z and 0-9, e.g. NVDA)")
            );
        }
    }

    function _addNewStocks(DeploymentLib.Deployment memory d) internal returns (DeploymentLib.Deployment memory) {
        uint256 first = d.stocks.length;
        for (uint256 i; i < newTickers.length; i++) {
            (bool exists,) = DeploymentLib.indexOf(d, newTickers[i]);
            require(!exists, string.concat(newTickers[i], " is already deployed on this chain"));
            vm.startBroadcast(deployerKey);
            DeploymentLib.Stock memory s = _deployStock(d, newTickers[i], newPrices[i]);
            vm.stopBroadcast();
            _approveFrom(botKey, address(s.token), address(d.router));
            _approveFrom(noiseKey, address(s.token), address(d.router));
            d = DeploymentLib.withStock(d, s);
        }
        for (uint256 i = first; i < d.stocks.length; i++) {
            _selfCheck(d, d.stocks[i], newPrices[i - first]);
        }
        return d;
    }

    /// @dev Runs inside the deployer's broadcast.
    function _deployStock(DeploymentLib.Deployment memory d, string memory ticker, uint256 priceE8)
        internal
        returns (DeploymentLib.Stock memory s)
    {
        s.ticker = ticker;
        s.addedAtBlock = block.number;
        s.token = new MockStock8056(string.concat("Mock ", ticker), string.concat("m", ticker), d.deployer);
        require(s.token.decimals() == PriceMath.STOCK_DECIMALS, "stock decimals do not match PriceMath");
        s.oracle = new MockOracle(string.concat(s.token.symbol(), " / ", QUOTE_CCY), 8, int256(priceE8), d.deployer);
        s.key = DeploymentLib.poolKey(d, address(s.token));
        s.stockIsCurrency0 = Currency.unwrap(s.key.currency0) == address(s.token);

        d.poolManager.initialize(s.key, PriceMath.sqrtPriceX96(priceE8, s.stockIsCurrency0));
        uint128 maxQuote = uint128(HOOK_MAX_QUOTE_PER_SWAP);
        uint128 maxStock = uint128(Math.mulDiv(HOOK_MAX_QUOTE_PER_SWAP * 11 / 10, PriceMath.SCALE, priceE8));
        if (s.stockIsCurrency0) d.hook.setSwapLimit(s.key, maxStock, maxQuote);
        else d.hook.setSwapLimit(s.key, maxQuote, maxStock);

        // Owner-only full-range liquidity. Mint with headroom; the router pulls exactly what the position needs.
        (uint256 stockAmount, uint256 liquidity) = PriceMath.fullRangeLiquidity(POOL_DEPTH_QUOTE, priceE8);
        d.quoteToken.mint(d.deployer, POOL_DEPTH_QUOTE * 2);
        s.token.mint(d.deployer, stockAmount * 2);
        s.token.approve(address(d.router), type(uint256).max);
        d.router.modifyLiquidity(
            s.key,
            ModifyLiquidityParams({
                tickLower: TickMath.minUsableTick(TICK_SPACING),
                tickUpper: TickMath.maxUsableTick(TICK_SPACING),
                liquidityDelta: int256(liquidity),
                salt: bytes32(0)
            }),
            ""
        );

        uint256 inventoryStock = Math.mulDiv(INVENTORY_STOCK_VALUE, PriceMath.SCALE, priceE8);
        d.quoteToken.mint(d.bot, INVENTORY_QUOTE);
        d.quoteToken.mint(d.noiseTrader, INVENTORY_QUOTE);
        s.token.mint(d.bot, inventoryStock);
        s.token.mint(d.noiseTrader, inventoryStock);
    }

    /// @dev Calls the deterministic CREATE2 factory explicitly (input = salt ++ initcode, output =
    ///      20-byte address). We don't rely on forge auto-routing `new X{salt: s}` through the
    ///      factory: on Unichain Sepolia it fell back to a plain CREATE and the hook landed at an
    ///      invalid address. Skips addresses already taken by an earlier identical deployment.
    function _deployHook(address poolManager, address owner) internal returns (EquityMeshHook) {
        bytes memory args = abi.encode(poolManager, owner);
        bytes memory initCode = abi.encodePacked(type(EquityMeshHook).creationCode, args);
        (address expected, bytes32 salt) = HookMiner.find(CREATE2_FACTORY, HOOK_FLAGS, type(EquityMeshHook).creationCode, args);
        while (expected.code.length != 0) {
            (expected, salt) =
                HookMiner.findFrom(CREATE2_FACTORY, HOOK_FLAGS, type(EquityMeshHook).creationCode, args, uint256(salt) + 1);
        }

        (bool ok, bytes memory ret) = CREATE2_FACTORY.call(abi.encodePacked(salt, initCode));
        require(ok && ret.length == 20, "CREATE2 factory deployment failed");
        address deployed = address(bytes20(ret));
        require(deployed == expected, "hook address mismatch");
        return EquityMeshHook(deployed);
    }

    function _approveFrom(uint256 walletKey, address token, address spender) internal {
        vm.startBroadcast(walletKey);
        MockUSDT(token).approve(spender, type(uint256).max); // any ERC-20
        vm.stopBroadcast();
    }

    function _write(DeploymentLib.Deployment memory d) internal {
        bool live = vm.isContext(VmSafe.ForgeContext.ScriptBroadcast);
        string memory file = DeploymentLib.write(d, live);
        console.log("");
        console.log(string.concat("  wrote ", file, live ? "" : "   (dry run: addresses are simulated)"));
    }

    // ------------------------------------------------------------------
    // Verification (local simulation only, nothing here is broadcast)
    // ------------------------------------------------------------------

    function _selfCheck(DeploymentLib.Deployment memory d, DeploymentLib.Stock memory s, uint256 priceE8) internal {
        PoolId id = s.key.toId();
        (uint160 sqrtP,,,) = d.poolManager.getSlot0(id);
        uint256 price = PriceMath.priceE8(sqrtP, s.stockIsCurrency0);
        uint256 diff = price > priceE8 ? price - priceE8 : priceE8 - price;

        require(diff * 10_000 <= priceE8, "pool price off the starting price by > 0.01%");
        require(d.poolManager.getLiquidity(id) > 0, "pool has no liquidity");
        require(d.hook.owner() == d.deployer && d.router.owner() == d.deployer, "wrong owner");
        require(!d.hook.paused(), "hook paused");
        require(d.quoteToken.allowance(d.bot, address(d.router)) == type(uint256).max, "bot quote approval missing");
        require(s.token.allowance(d.bot, address(d.router)) == type(uint256).max, "bot stock approval missing");
        require(s.token.allowance(d.noiseTrader, address(d.router)) == type(uint256).max, "noise approval missing");

        // Simulated bot buy through the live Quoter + router (not broadcast).
        bool quoteToStock = !s.stockIsCurrency0; // zeroForOne when the quote token is currency0
        (uint256 quoted,) = d.quoter.quoteExactInputSingle(
            IV4Quoter.QuoteExactSingleParams({
                poolKey: s.key, zeroForOne: quoteToStock, exactAmount: uint128(SELF_CHECK_QUOTE_IN), hookData: ""
            })
        );
        uint256 minOut = Math.mulDiv(quoted, 9_950, 10_000);
        vm.prank(d.bot);
        uint256 out = d.router.swapExactInputSingle(
            s.key, quoteToStock, SELF_CHECK_QUOTE_IN, minOut, block.timestamp + 300, abi.encode(SELF_CHECK_TAG)
        );
        require(out >= minOut, "self-check swap below min-out");

        console.log("");
        console.log(string.concat(" SELF-CHECK ", s.ticker, " (simulated, not broadcast)"));
        console.log(string.concat("  pool price             ", Fmt.units(price, 8, 4), " ", QUOTE_CCY));
        console.log("  pool liquidity          ", uint256(d.poolManager.getLiquidity(id)));
        console.log(
            string.concat(
                "  quoted                 ",
                Fmt.units(SELF_CHECK_QUOTE_IN, PriceMath.QUOTE_DECIMALS, 2),
                " mUSDT -> ",
                Fmt.units(quoted, 18, 6),
                " ",
                s.token.symbol()
            )
        );
        console.log(string.concat("  router swap received   ", Fmt.units(out, 18, 6), " ", s.token.symbol()));
        console.log("  result                  OK");
    }

    function _logSummary(DeploymentLib.Deployment memory d) internal view {
        console.log("");
        console.log("==============================================================");
        console.log(string.concat(" EquityMesh deployment | ", d.chainName, " (", vm.toString(block.chainid), ")"));
        console.log("==============================================================");
        console.log("  deployer / owner ", d.deployer);
        console.log("  bot              ", d.bot);
        console.log("  noise trader     ", d.noiseTrader);
        console.log("  PoolManager      ", address(d.poolManager));
        console.log(string.concat("  quote token       ", vm.toString(address(d.quoteToken)), "  ", d.quoteToken.symbol()));
        console.log(string.concat("  ETH oracle        ", vm.toString(address(d.ethOracle)), "  ", d.ethOracle.description()));
        console.log("  EquityMeshHook   ", address(d.hook));
        console.log("  EquityMeshRouter ", address(d.router));
        for (uint256 i; i < d.stocks.length; i++) {
            DeploymentLib.Stock memory s = d.stocks[i];
            console.log(string.concat("  [", s.ticker, "] token   ", vm.toString(address(s.token)), "  ", s.token.symbol()));
            console.log(string.concat("  [", s.ticker, "] oracle  ", vm.toString(address(s.oracle)), "  ", s.oracle.description()));
            console.log(string.concat("  [", s.ticker, "] poolId  ", vm.toString(PoolId.unwrap(s.key.toId()))));
        }
    }
}
