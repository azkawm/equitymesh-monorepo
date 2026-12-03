// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm, console} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {SignedMath} from "@openzeppelin/contracts/utils/math/SignedMath.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "@uniswap/v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";
import {Currency} from "@uniswap/v4-core/src/types/Currency.sol";
import {BalanceDelta, BalanceDeltaLibrary} from "@uniswap/v4-core/src/types/BalanceDelta.sol";
import {SwapParams, ModifyLiquidityParams} from "@uniswap/v4-core/src/types/PoolOperation.sol";
import {TickMath} from "@uniswap/v4-core/src/libraries/TickMath.sol";
import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolSwapTest} from "@uniswap/v4-core/src/test/PoolSwapTest.sol";
import {PoolModifyLiquidityTest} from "@uniswap/v4-core/src/test/PoolModifyLiquidityTest.sol";

import {MockUSDT} from "../../src/MockUSDT.sol";
import {MockStock8056} from "../../src/MockStock8056.sol";
import {MockOracle} from "../../src/MockOracle.sol";
import {EquityMeshHook} from "../../src/EquityMeshHook.sol";
import {HookMiner} from "../../script/utils/HookMiner.sol";
import {Chains} from "../../script/utils/Chains.sol";
import {PriceMath} from "../../script/utils/PriceMath.sol";
import {IV4Quoter} from "./IV4Quoter.sol";
import {Fmt} from "../utils/Fmt.sol";

/// @notice Multi-chain fork harness for EquityMesh's deterministic (no-AI) arbitrage baseline.
///
/// Cycle:  market snapshot -> STRATEGY proposes -> RISK ENGINE re-quotes + applies policy
///         -> EXECUTOR (fresh quote, min-out) -> estimated vs actual cost report.
///
/// Settlement model: the bot holds inventory on every chain (quote + stock, i.e. mUSDT + mNVDA).
/// It buys the stock with the quote token on the cheap chain and sells the same amount of stock
/// on the rich chain in the
/// same cycle. No bridge is used in the trade loop; a "rebalance reserve" is charged instead
/// to account for moving inventory back later.
abstract contract ForkArbBase is Test {
    using PoolIdLibrary for PoolKey;
    using BalanceDeltaLibrary for BalanceDelta;

    // ------------------------------------------------------------------
    // Market setup
    // ------------------------------------------------------------------
    // Prices are quote currency (USD) per unit with 8 decimals; amounts named "quote" are mUSDT
    // raw units (6 decimals), "stock" amounts are mNVDA raw units (18 decimals).
    string internal constant QUOTE_CCY = "USD";
    string internal constant QUOTE_SYMBOL = "mUSDT";
    string internal constant STOCK_SYMBOL = "mNVDA";
    uint256 internal constant ORACLE_STOCK_PRICE_E8 = 180e8; // mNVDA reference price 180 USD
    uint256 internal constant ORACLE_ETH_PRICE_E8 = 3_000e8; // gas token price (placeholder)
    uint24 internal constant LP_FEE = 3_000; // 0.30% (v4 fee units: hundredths of a bip)
    int24 internal constant TICK_SPACING = 60;
    uint256 internal constant POOL_DEPTH_QUOTE = 500_000 * PriceMath.QUOTE_UNIT; // full-range liquidity, quote side ($500k)
    uint256 internal constant BOT_QUOTE_PER_CHAIN = 100_000 * PriceMath.QUOTE_UNIT; // $100k mUSDT
    uint256 internal constant BOT_STOCK_PER_CHAIN = 600e18; // 600 mNVDA (~$108k)

    // ------------------------------------------------------------------
    // On-chain hook policy (enforced by EquityMeshHook on every pool)
    // ------------------------------------------------------------------
    uint160 internal constant HOOK_FLAGS =
        Hooks.BEFORE_INITIALIZE_FLAG | Hooks.BEFORE_SWAP_FLAG | Hooks.AFTER_SWAP_FLAG;
    uint128 internal constant HOOK_MAX_QUOTE_PER_SWAP = uint128(25_000 * PriceMath.QUOTE_UNIT); // $25k mUSDT
    uint128 internal constant HOOK_MAX_STOCK_PER_SWAP = 153e18; // ~$27.5k of mNVDA (DeployEquityMesh: $25k + 10%)
    bytes32 internal constant EXECUTOR_TAG = bytes32("equitymesh-baseline-bot");

    // ------------------------------------------------------------------
    // Risk policy (fixed; the strategy cannot change these)
    // ------------------------------------------------------------------
    uint256 internal constant MIN_NET_PROFIT_QUOTE = 1 * PriceMath.QUOTE_UNIT; // $1
    uint256 internal constant MAX_NOTIONAL_QUOTE = 20_000 * PriceMath.QUOTE_UNIT; // $20k, below the $25k hook cap
    uint256 internal constant MAX_ORACLE_AGE = 1 hours;
    uint256 internal constant MAX_POOL_ORACLE_DEVIATION_BPS = 1_000; // 10%
    uint256 internal constant MAX_SLIPPAGE_BPS = 50; // vs fresh quote
    uint256 internal constant REBALANCE_RESERVE_BPS = 10; // future bridge/rebalance cost
    uint256 internal constant SWAP_GAS_ESTIMATE = 220_000; // per leg incl. hook (measured ~203k-215k)

    /// @dev Policy gas price for both L2 venues (live testnet gas is not representative).
    uint256 internal constant L2_GAS_PRICE_WEI = 0.02 gwei;

    // ------------------------------------------------------------------
    // Types
    // ------------------------------------------------------------------
    struct Venue {
        string name;
        uint256 forkId;
        uint256 chainId;
        IPoolManager manager;
        IV4Quoter quoter;
        uint256 gasPriceWei;
        uint256 liveBaseFee;
        MockUSDT quoteToken;
        MockStock8056 stock;
        MockOracle stockOracle;
        MockOracle ethOracle;
        EquityMeshHook hook;
        PoolSwapTest swapRouter;
        PoolModifyLiquidityTest lpRouter;
        PoolKey key;
        bool stockIsCurrency0;
    }

    struct Proposal {
        bool hasEdge;
        uint256 activeVenues; // venues whose hook is not paused
        uint256 buy; // venue index
        uint256 sell; // venue index
        uint256 buyMidE8;
        uint256 sellMidE8;
        uint256 quoteIn;
        uint256 stockOut;
        uint256 quoteOut;
    }

    /// @dev All quote figures use mUSDT raw units (6 decimals).
    struct Costs {
        uint256 quoteIn;
        uint256 stockOut;
        uint256 quoteOut;
        int256 midEdge; // profit if both legs filled at pre-trade mid with zero fees
        uint256 lpFeeBuy;
        uint256 lpFeeSell;
        int256 priceImpact; // residual: midEdge - fees - gross
        int256 gross; // quoteOut - quoteIn
        uint256 gasUnitsBuy;
        uint256 gasUnitsSell;
        uint256 gasQuoteBuy;
        uint256 gasQuoteSell;
        uint256 rebalanceReserve;
        int256 net;
    }

    struct Check {
        string name;
        string failCode;
        bool pass;
        string detail;
    }

    struct Verdict {
        bool approved;
        string reason;
        Check[8] checks;
    }

    struct Execution {
        uint256 minStockOut;
        uint256 minQuoteOut;
        uint256 stockOut;
        uint256 quoteOut;
        uint256 gasBuy;
        uint256 gasSell;
        uint256 hookEvents; // EquityMeshSwap events carrying our executor tag
    }

    struct Result {
        bool proposed;
        bool approved;
        bool executed;
        string reason;
        uint256 buy;
        uint256 sell;
        uint256 hookEvents;
        Costs est;
        Costs act;
        int256 gapBeforeBps;
        int256 gapAfterBps;
    }

    Venue[] internal venues;
    address internal bot = makeAddr("bot");

    string internal constant RULE = "==========================================================================";
    string internal constant THIN = "--------------------------------------------------------------------------";

    // ==================================================================
    // Setup
    // ==================================================================

    /// @notice The two OP-stack L2s of the live deployment (script/utils/Chains.sol): venue 0 = Base
    ///         Sepolia, venue 1 = Unichain Sepolia. Ethereum Sepolia is deployed too but not forked
    ///         here (slow, and it adds no new code path).
    /// @param devBase / devUnichain  pool price deviation from the oracle, in bps.
    function _setUpMarkets(int256 devBase, int256 devUnichain) internal {
        _addVenue(Chains.byId(84532), devBase);
        _addVenue(Chains.byId(1301), devUnichain);
    }

    function _addVenue(Chains.Chain memory c, int256 deviationBps) internal {
        string memory url = vm.envOr(c.rpcEnv, string(""));
        if (bytes(url).length == 0) url = c.rpcDefault;
        uint256 forkId = vm.createSelectFork(url);
        require(block.chainid == c.chainId, string.concat(c.name, ": RPC returned wrong chain id"));

        Venue storage v = venues.push();
        v.name = c.name;
        v.forkId = forkId;
        v.chainId = block.chainid;
        v.manager = IPoolManager(c.poolManager);
        v.quoter = IV4Quoter(c.quoter);
        v.gasPriceWei = L2_GAS_PRICE_WEI;
        v.liveBaseFee = block.basefee;
        require(address(v.manager).code.length > 0, string.concat(c.name, ": PoolManager not deployed"));
        require(address(v.quoter).code.length > 0, string.concat(c.name, ": Quoter not deployed"));

        v.quoteToken = new MockUSDT(address(this));
        v.stock = new MockStock8056("Mock NVDA", STOCK_SYMBOL, address(this));
        v.stockOracle = new MockOracle(string.concat(STOCK_SYMBOL, " / ", QUOTE_CCY), 8, int256(ORACLE_STOCK_PRICE_E8), address(this));
        v.ethOracle = new MockOracle(string.concat("ETH / ", QUOTE_CCY), 8, int256(ORACLE_ETH_PRICE_E8), address(this));
        v.swapRouter = new PoolSwapTest(v.manager);
        v.lpRouter = new PoolModifyLiquidityTest(v.manager);
        v.hook = _deployHook(v.manager);

        v.stockIsCurrency0 = address(v.stock) < address(v.quoteToken);
        v.key = PoolKey({
            currency0: Currency.wrap(v.stockIsCurrency0 ? address(v.stock) : address(v.quoteToken)),
            currency1: Currency.wrap(v.stockIsCurrency0 ? address(v.quoteToken) : address(v.stock)),
            fee: LP_FEE,
            tickSpacing: TICK_SPACING,
            hooks: IHooks(address(v.hook))
        });

        // Pool opens at the oracle price shifted by the scenario's deviation.
        uint256 poolPriceE8 = Math.mulDiv(_oraclePriceE8(v.stockOracle), uint256(10_000 + deviationBps), 10_000);
        v.manager.initialize(v.key, _sqrtPriceX96(poolPriceE8, v.stockIsCurrency0));
        _setHookLimits(v);
        _seedLiquidity(v, poolPriceE8);
        _fundBot(v);
    }

    /// @dev Mines a CREATE2 salt so the hook address carries HOOK_FLAGS, then deploys from this contract.
    function _deployHook(IPoolManager manager) internal returns (EquityMeshHook hook) {
        bytes memory args = abi.encode(address(manager), address(this));
        (address expected, bytes32 salt) =
            HookMiner.find(address(this), HOOK_FLAGS, type(EquityMeshHook).creationCode, args);
        hook = new EquityMeshHook{salt: salt}(manager, address(this));
        require(address(hook) == expected, "hook address mismatch");
    }

    function _setHookLimits(Venue storage v) internal {
        PoolKey memory key = v.key;
        if (v.stockIsCurrency0) v.hook.setSwapLimit(key, HOOK_MAX_STOCK_PER_SWAP, HOOK_MAX_QUOTE_PER_SWAP);
        else v.hook.setSwapLimit(key, HOOK_MAX_QUOTE_PER_SWAP, HOOK_MAX_STOCK_PER_SWAP);
    }

    /// @dev Emergency pause on one venue's hook (owner = this test contract).
    function _pauseVenue(uint256 i) internal {
        vm.selectFork(venues[i].forkId);
        venues[i].hook.setPaused(true);
    }

    function _seedLiquidity(Venue storage v, uint256 priceE8) internal {
        uint256 quoteAmt = POOL_DEPTH_QUOTE;
        uint256 stockAmt = Math.mulDiv(quoteAmt, PriceMath.SCALE, priceE8);
        uint256 liquidity = Math.sqrt(quoteAmt * stockAmt); // full range: L = sqrt(x * y)

        v.quoteToken.mint(address(this), quoteAmt * 2);
        v.stock.mint(address(this), stockAmt * 2);
        v.quoteToken.approve(address(v.lpRouter), type(uint256).max);
        v.stock.approve(address(v.lpRouter), type(uint256).max);

        v.lpRouter.modifyLiquidity(
            v.key,
            ModifyLiquidityParams({
                tickLower: TickMath.minUsableTick(TICK_SPACING),
                tickUpper: TickMath.maxUsableTick(TICK_SPACING),
                liquidityDelta: int256(liquidity),
                salt: bytes32(0)
            }),
            ""
        );
    }

    function _fundBot(Venue storage v) internal {
        v.quoteToken.mint(bot, BOT_QUOTE_PER_CHAIN);
        v.stock.mint(bot, BOT_STOCK_PER_CHAIN);
        vm.startPrank(bot);
        v.quoteToken.approve(address(v.swapRouter), type(uint256).max);
        v.stock.approve(address(v.swapRouter), type(uint256).max);
        vm.stopPrank();
    }

    // ==================================================================
    // One monitoring cycle
    // ==================================================================

    function _runCycle(string memory scenario) internal returns (Result memory r) {
        _logHeader(scenario);
        _logMarket();

        Proposal memory p = _strategy();
        _logStrategy(p);
        (r.buy, r.sell) = (p.buy, p.sell);
        r.gapBeforeBps = _gapBps(p.buyMidE8, p.sellMidE8);
        r.gapAfterBps = r.gapBeforeBps;

        if (!p.hasEdge) {
            r.reason = p.activeVenues < 2 ? "INSUFFICIENT_ACTIVE_VENUES" : "NO_GROSS_EDGE";
            _logFooter("NO_ACTION", r.reason);
            return r;
        }
        r.proposed = true;

        Verdict memory verdict;
        (verdict, r.est) = _riskEngine(p);
        r.approved = verdict.approved;
        r.reason = verdict.reason;
        _logRisk(verdict);

        int256[4] memory invBefore = _botInventory(p);
        Execution memory ex;
        if (r.approved) {
            ex = _execute(p);
            r.executed = true;
            r.hookEvents = ex.hookEvents;
            r.act = _costs(p, p.quoteIn, ex.stockOut, ex.quoteOut, ex.gasBuy, ex.gasSell);
            _logExecution(p, ex);
            r.gapAfterBps = _gapBps(_poolPriceE8(venues[p.buy]), _poolPriceE8(venues[p.sell]));
        }

        _logCosts(r.est, r.act, r.executed);
        if (r.executed) _logResult(p, r, invBefore);
        _logFooter(r.approved ? "ARBITRAGE EXECUTED" : "REJECTED", r.reason);
    }

    // ==================================================================
    // Strategy (deterministic baseline; this slot is where the AI agent plugs in later)
    // ==================================================================

    function _strategy() internal returns (Proposal memory p) {
        uint256 minMid = type(uint256).max;
        uint256 maxMid;
        for (uint256 i; i < venues.length; i++) {
            if (_isPaused(venues[i])) continue; // monitor skips paused venues
            p.activeVenues++;
            uint256 mid = _poolPriceE8(venues[i]);
            if (mid < minMid) (minMid, p.buy) = (mid, i);
            if (mid > maxMid) (maxMid, p.sell) = (mid, i);
        }
        if (p.activeVenues < 2) return p;
        p.buyMidE8 = minMid;
        p.sellMidE8 = maxMid;
        if (p.buy == p.sell) return p;

        p.quoteIn = _optimalSize(p.buy, p.sell);
        p.stockOut = _quote(venues[p.buy], true, p.quoteIn);
        p.quoteOut = _quote(venues[p.sell], false, p.stockOut);
        p.hasEdge = p.quoteOut > p.quoteIn;
    }

    /// @dev Ternary search for the size that maximises quoted gross profit (concave in size).
    function _optimalSize(uint256 buy, uint256 sell) internal returns (uint256) {
        (uint256 hi,) = _botBalances(venues[buy]);
        (uint256 hookMaxQuote,) = _hookLimits(venues[buy]);
        if (hookMaxQuote != 0) hi = Math.min(hi, hookMaxQuote); // stay inside the on-chain cap
        uint256 lo = 10 * PriceMath.QUOTE_UNIT; // $10
        for (uint256 i; i < 80 && hi - lo > PriceMath.QUOTE_UNIT; i++) {
            uint256 m1 = lo + (hi - lo) / 3;
            uint256 m2 = hi - (hi - lo) / 3;
            if (_grossAt(buy, sell, m1) < _grossAt(buy, sell, m2)) lo = m1;
            else hi = m2;
        }
        return (lo + hi) / 2;
    }

    function _grossAt(uint256 buy, uint256 sell, uint256 quoteIn) internal returns (int256) {
        uint256 stockOut = _quote(venues[buy], true, quoteIn);
        return int256(_quote(venues[sell], false, stockOut)) - int256(quoteIn);
    }

    // ==================================================================
    // Risk engine (independent re-quote + fixed policy)
    // ==================================================================

    function _riskEngine(Proposal memory p) internal returns (Verdict memory v, Costs memory est) {
        Venue storage b = venues[p.buy];
        Venue storage s = venues[p.sell];

        // Never trust the proposal's numbers: re-quote both legs.
        uint256 stockOut = _quote(b, true, p.quoteIn);
        uint256 quoteOut = _quote(s, false, stockOut);
        est = _costs(p, p.quoteIn, stockOut, quoteOut, SWAP_GAS_ESTIMATE, SWAP_GAS_ESTIMATE);

        uint256 age = Math.max(_oracleAge(b), _oracleAge(s));
        v.checks[0] = Check(
            "Oracle freshness",
            "ORACLE_STALE",
            age <= MAX_ORACLE_AGE,
            string.concat("max age ", Fmt.commas(age), "s (limit ", Fmt.commas(MAX_ORACLE_AGE), "s)")
        );

        uint256 dev = Math.max(_absDeviationBps(b, p.buyMidE8), _absDeviationBps(s, p.sellMidE8));
        v.checks[1] = Check(
            "Pool vs oracle deviation",
            "POOL_ORACLE_DEVIATION",
            dev <= MAX_POOL_ORACLE_DEVIATION_BPS,
            string.concat(
                "max ", Fmt.units(dev, 2, 2), "% (limit ", Fmt.units(MAX_POOL_ORACLE_DEVIATION_BPS, 2, 2), "%)"
            )
        );

        v.checks[2] = Check(
            "Max notional",
            "SIZE_ABOVE_MAX",
            p.quoteIn <= MAX_NOTIONAL_QUOTE,
            string.concat(_qt(p.quoteIn), " (limit ", _qt(MAX_NOTIONAL_QUOTE), ")")
        );

        (uint256 quoteOnBuy,) = _botBalances(b);
        (, uint256 stockOnSell) = _botBalances(s);
        v.checks[3] = Check(
            "Inventory available",
            "INSUFFICIENT_INVENTORY",
            quoteOnBuy >= p.quoteIn && stockOnSell >= stockOut,
            string.concat(_qt(quoteOnBuy), " on ", b.name, " | ", _stk(stockOnSell), " on ", s.name)
        );

        (v.checks[4], v.checks[5]) = _hookChecks(p, stockOut, quoteOut);

        v.checks[6] = Check(
            "Gross edge after LP fees",
            "NO_GROSS_EDGE",
            est.gross > 0,
            string.concat(_sqt(est.gross), " ", QUOTE_SYMBOL)
        );

        v.checks[7] = Check(
            "Net profit >= minimum",
            "NET_PROFIT_BELOW_MINIMUM",
            est.net >= int256(MIN_NET_PROFIT_QUOTE),
            string.concat(_sqt(est.net), " ", QUOTE_SYMBOL, " (min ", Fmt.units(MIN_NET_PROFIT_QUOTE, PriceMath.QUOTE_DECIMALS, 2), ")")
        );

        v.approved = true;
        v.reason = "APPROVED";
        for (uint256 i; i < v.checks.length; i++) {
            if (!v.checks[i].pass) {
                v.approved = false;
                v.reason = v.checks[i].failCode;
                break;
            }
        }
    }

    /// @dev Reads each venue's EquityMeshHook state so the bot never sends a swap the hook would revert.
    function _hookChecks(Proposal memory p, uint256 stockOut, uint256 quoteOut)
        internal
        returns (Check memory pausedCheck, Check memory limitCheck)
    {
        Venue storage b = venues[p.buy];
        Venue storage s = venues[p.sell];

        bool buyPaused = _isPaused(b);
        bool sellPaused = _isPaused(s);
        pausedCheck = Check(
            "Venues not paused (hook)",
            "VENUE_PAUSED",
            !buyPaused && !sellPaused,
            string.concat(b.name, buyPaused ? " PAUSED" : " live", " | ", s.name, sellPaused ? " PAUSED" : " live")
        );

        (uint256 buyMaxQuote, uint256 buyMaxStock) = _hookLimits(b);
        bool ok = _within(p.quoteIn, buyMaxQuote) && _within(stockOut, buyMaxStock);
        (uint256 sellMaxQuote, uint256 sellMaxStock) = _hookLimits(s);
        ok = ok && _within(stockOut, sellMaxStock) && _within(quoteOut, sellMaxQuote);
        limitCheck = Check(
            "Within hook swap limits",
            "HOOK_LIMIT_EXCEEDED",
            ok,
            string.concat("max ", _qt(buyMaxQuote), " / ", _stk(buyMaxStock), " per swap")
        );
    }

    // ==================================================================
    // Executor
    // ==================================================================

    function _execute(Proposal memory p) internal returns (Execution memory ex) {
        Venue storage b = venues[p.buy];
        Venue storage s = venues[p.sell];

        // Refresh the quote immediately before each leg; enforce min-out against it.
        uint256 events;
        ex.minStockOut = _minOut(_quote(b, true, p.quoteIn));
        (ex.stockOut, ex.gasBuy, events) = _swap(b, true, p.quoteIn, ex.minStockOut);
        ex.hookEvents += events;

        ex.minQuoteOut = _minOut(_quote(s, false, ex.stockOut));
        (ex.quoteOut, ex.gasSell, events) = _swap(s, false, ex.stockOut, ex.minQuoteOut);
        ex.hookEvents += events;
    }

    /// @return amountOut  tokens received
    /// @return gasUsed    measured gas incl. 21k intrinsic
    /// @return hookEvents EquityMeshSwap events emitted by this venue's hook with our executor tag
    function _swap(Venue storage v, bool quoteToStock, uint256 amountIn, uint256 minOut)
        internal
        returns (uint256 amountOut, uint256 gasUsed, uint256 hookEvents)
    {
        vm.selectFork(v.forkId);
        bool zeroForOne = _zeroForOne(v, quoteToStock);

        // Reset warm storage so the measured gas resembles a standalone transaction.
        vm.cool(address(v.manager));
        vm.cool(address(v.swapRouter));
        vm.cool(address(v.quoteToken));
        vm.cool(address(v.stock));
        vm.cool(address(v.hook));

        vm.recordLogs();
        BalanceDelta delta;
        (delta, gasUsed) = _measuredSwap(v, zeroForOne, amountIn);

        amountOut = uint256(uint128(zeroForOne ? delta.amount1() : delta.amount0()));
        require(amountOut >= minOut, "SLIPPAGE_EXCEEDED");
        hookEvents = _countHookEvents(address(v.hook));
    }

    function _measuredSwap(Venue storage v, bool zeroForOne, uint256 amountIn)
        internal
        returns (BalanceDelta delta, uint256 gasUsed)
    {
        SwapParams memory params = SwapParams({
            zeroForOne: zeroForOne,
            amountSpecified: -int256(amountIn), // negative = exact input
            sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
        });
        bytes memory hookData = abi.encode(EXECUTOR_TAG);

        vm.prank(bot);
        uint256 g = gasleft();
        delta = v.swapRouter.swap(v.key, params, PoolSwapTest.TestSettings(false, false), hookData);
        gasUsed = g - gasleft() + 21_000; // + intrinsic transaction cost
    }

    function _countHookEvents(address hook) internal view returns (uint256 n) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (
                logs[i].emitter == hook && logs[i].topics[0] == EquityMeshHook.EquityMeshSwap.selector
                    && logs[i].topics[3] == EXECUTOR_TAG
            ) n++;
        }
    }

    // ==================================================================
    // Cost model
    // ==================================================================

    function _costs(
        Proposal memory p,
        uint256 quoteIn,
        uint256 stockOut,
        uint256 quoteOut,
        uint256 gasUnitsBuy,
        uint256 gasUnitsSell
    ) internal returns (Costs memory c) {
        Venue storage b = venues[p.buy];
        Venue storage s = venues[p.sell];

        c.quoteIn = quoteIn;
        c.stockOut = stockOut;
        c.quoteOut = quoteOut;
        c.midEdge = int256(Math.mulDiv(quoteIn, p.sellMidE8, p.buyMidE8)) - int256(quoteIn);
        c.lpFeeBuy = Math.mulDiv(quoteIn, LP_FEE, 1e6);
        c.lpFeeSell = _stockToQuote(Math.mulDiv(stockOut, LP_FEE, 1e6), p.sellMidE8);
        c.gross = int256(quoteOut) - int256(quoteIn);
        c.priceImpact = c.midEdge - int256(c.lpFeeBuy) - int256(c.lpFeeSell) - c.gross;
        c.gasUnitsBuy = gasUnitsBuy;
        c.gasUnitsSell = gasUnitsSell;
        c.gasQuoteBuy = _gasQuote(b, gasUnitsBuy);
        c.gasQuoteSell = _gasQuote(s, gasUnitsSell);
        c.rebalanceReserve = Math.mulDiv(quoteIn, REBALANCE_RESERVE_BPS, 10_000);
        c.net = c.gross - int256(c.gasQuoteBuy) - int256(c.gasQuoteSell) - int256(c.rebalanceReserve);
    }

    // ==================================================================
    // Chain reads
    // ==================================================================

    function _quote(Venue storage v, bool quoteToStock, uint256 amountIn) internal returns (uint256 amountOut) {
        vm.selectFork(v.forkId);
        (amountOut,) = v.quoter.quoteExactInputSingle(
            IV4Quoter.QuoteExactSingleParams({
                poolKey: v.key,
                zeroForOne: _zeroForOne(v, quoteToStock),
                exactAmount: uint128(amountIn),
                hookData: ""
            })
        );
    }

    /// @return quote currency per stock token with 8 decimals, from the pool's sqrtPriceX96.
    function _poolPriceE8(Venue storage v) internal returns (uint256) {
        vm.selectFork(v.forkId);
        (uint160 sqrtP,,,) = StateLibrary.getSlot0(v.manager, v.key.toId());
        // raw ratio quoteRaw/stockRaw = priceE8 / PriceMath.SCALE (stock + price - quote decimals)
        if (v.stockIsCurrency0) return Math.mulDiv(Math.mulDiv(sqrtP, sqrtP, 1 << 96), PriceMath.SCALE, 1 << 96);
        return Math.mulDiv(Math.mulDiv(1 << 96, 1 << 96, sqrtP), PriceMath.SCALE, sqrtP);
    }

    function _oraclePriceE8(MockOracle o) internal view returns (uint256) {
        (, int256 answer,,,) = o.latestRoundData();
        return uint256(answer);
    }

    function _oracleAge(Venue storage v) internal returns (uint256) {
        vm.selectFork(v.forkId);
        (,,, uint256 updatedAt,) = v.stockOracle.latestRoundData();
        return block.timestamp - updatedAt;
    }

    function _deviationBps(Venue storage v, uint256 midE8) internal returns (int256) {
        vm.selectFork(v.forkId);
        int256 oracle = int256(_oraclePriceE8(v.stockOracle));
        return (int256(midE8) - oracle) * 10_000 / oracle;
    }

    function _absDeviationBps(Venue storage v, uint256 midE8) internal returns (uint256) {
        return SignedMath.abs(_deviationBps(v, midE8));
    }

    function _gasQuote(Venue storage v, uint256 gasUnits) internal returns (uint256) {
        vm.selectFork(v.forkId);
        // wei * (quote/ETH e8) -> quote raw: / 1e18 (wei) / 1e8 (price) * 10^QUOTE_DECIMALS
        return Math.mulDiv(gasUnits * v.gasPriceWei, _oraclePriceE8(v.ethOracle), 10 ** (18 + PriceMath.PRICE_DECIMALS - PriceMath.QUOTE_DECIMALS));
    }

    function _isPaused(Venue storage v) internal returns (bool) {
        vm.selectFork(v.forkId);
        return v.hook.paused();
    }

    /// @return maxQuote   per-swap cap on the quote side (0 = unlimited)
    /// @return maxStock per-swap cap on the stock side (0 = unlimited)
    function _hookLimits(Venue storage v) internal returns (uint256 maxQuote, uint256 maxStock) {
        vm.selectFork(v.forkId);
        (uint128 max0, uint128 max1) = v.hook.swapLimits(v.key.toId());
        (maxQuote, maxStock) = v.stockIsCurrency0 ? (uint256(max1), uint256(max0)) : (uint256(max0), uint256(max1));
    }

    function _botBalances(Venue storage v) internal returns (uint256 quote, uint256 stock) {
        vm.selectFork(v.forkId);
        return (v.quoteToken.balanceOf(bot), v.stock.balanceOf(bot));
    }

    /// @return inv [quote on buy, stock on buy, quote on sell, stock on sell]
    function _botInventory(Proposal memory p) internal returns (int256[4] memory inv) {
        (uint256 a, uint256 b) = _botBalances(venues[p.buy]);
        (uint256 c, uint256 d) = _botBalances(venues[p.sell]);
        inv = [int256(a), int256(b), int256(c), int256(d)];
    }

    // ==================================================================
    // Pure helpers
    // ==================================================================

    function _zeroForOne(Venue storage v, bool quoteToStock) internal view returns (bool) {
        // Input token is currency0 <=> zeroForOne.
        return quoteToStock ? !v.stockIsCurrency0 : v.stockIsCurrency0;
    }

    function _sqrtPriceX96(uint256 priceE8, bool stockIs0) internal pure returns (uint160) {
        uint256 ratioX192 = stockIs0 ? Math.mulDiv(priceE8, 1 << 192, PriceMath.SCALE) : Math.mulDiv(PriceMath.SCALE, 1 << 192, priceE8);
        return uint160(Math.sqrt(ratioX192, Math.Rounding.Ceil));
    }

    function _stockToQuote(uint256 stockRaw, uint256 priceE8) internal pure returns (uint256) {
        return Math.mulDiv(stockRaw, priceE8, PriceMath.SCALE);
    }

    function _minOut(uint256 quoted) internal pure returns (uint256) {
        return Math.mulDiv(quoted, 10_000 - MAX_SLIPPAGE_BPS, 10_000);
    }

    function _gapBps(uint256 buyMidE8, uint256 sellMidE8) internal pure returns (int256) {
        if (buyMidE8 == 0) return 0;
        return (int256(sellMidE8) - int256(buyMidE8)) * 10_000 / int256(buyMidE8);
    }

    function _within(uint256 amount, uint256 max) internal pure returns (bool) {
        return max == 0 || amount <= max;
    }

    // ==================================================================
    // Logging
    // ==================================================================

    function _qt(uint256 v) internal pure returns (string memory) {
        return string.concat(Fmt.units(v, PriceMath.QUOTE_DECIMALS, 2), " ", QUOTE_SYMBOL);
    }

    function _sqt(int256 v) internal pure returns (string memory) {
        return Fmt.signedUnits(v, PriceMath.QUOTE_DECIMALS, 2);
    }

    function _cost(uint256 v) internal pure returns (string memory) {
        return Fmt.signedUnits(-int256(v), PriceMath.QUOTE_DECIMALS, 2);
    }

    function _stk(uint256 v) internal pure returns (string memory) {
        return string.concat(Fmt.units(v, 18, 4), " ", STOCK_SYMBOL);
    }

    function _px(uint256 e8) internal pure returns (string memory) {
        return string.concat(Fmt.units(e8, 8, 2), " ", QUOTE_CCY);
    }

    function _gwei(uint256 w) internal pure returns (string memory) {
        return string.concat(Fmt.units(w, 9, 3), " gwei");
    }

    function _section(string memory title) internal pure {
        console.log("");
        console.log(string.concat(" ", title));
        console.log(THIN);
    }

    function _kv(string memory k, string memory v) internal pure {
        console.log(string.concat("  ", Fmt.padRight(k, 30), v));
    }

    function _row3(string memory k, string memory a, string memory b) internal pure {
        console.log(string.concat("  ", Fmt.padRight(k, 34), Fmt.padLeft(a, 18), Fmt.padLeft(b, 18)));
    }

    function _logHeader(string memory scenario) internal pure {
        console.log("");
        console.log(RULE);
        console.log(string.concat(" EquityMesh | cross-chain arbitrage cycle | ", scenario));
        console.log(RULE);
    }

    function _logFooter(string memory outcome, string memory reason) internal pure {
        console.log("");
        console.log(RULE);
        console.log(string.concat(" OUTCOME: ", outcome, "   (", reason, ")"));
        console.log(RULE);
    }

    function _logMarket() internal {
        _section("[1] MARKET SNAPSHOT");
        vm.selectFork(venues[0].forkId);
        _kv(string.concat("Oracle ", venues[0].stockOracle.description()), _px(_oraclePriceE8(venues[0].stockOracle)));
        _kv(string.concat("Oracle ", venues[0].ethOracle.description()), _px(_oraclePriceE8(venues[0].ethOracle)));
        _kv(
            "Pool",
            string.concat(
                STOCK_SYMBOL, "/", QUOTE_SYMBOL, "  fee 0.30%  full-range  ", _qt(POOL_DEPTH_QUOTE), " depth"
            )
        );
        _kv(
            "Hook (EquityMeshHook)",
            string.concat(
                "owner-only pools | pause | max ",
                Fmt.units(HOOK_MAX_QUOTE_PER_SWAP, PriceMath.QUOTE_DECIMALS, 0),
                " ", QUOTE_SYMBOL, " / ",
                Fmt.units(HOOK_MAX_STOCK_PER_SWAP, 18, 0),
                " ", STOCK_SYMBOL, " per swap"
            )
        );
        console.log("");
        // Split into two concats: an 8-argument string.concat is too deep for the legacy pipeline.
        string memory left = string.concat(
            "  ", Fmt.padRight("Venue", 18), Fmt.padLeft("Chain ID", 10), Fmt.padLeft("Pool mid", 12)
        );
        string memory right = string.concat(
            Fmt.padLeft("vs oracle", 11),
            Fmt.padLeft("Hook", 8),
            Fmt.padLeft("Gas (policy)", 14),
            Fmt.padLeft("Gas (live)", 14)
        );
        console.log(string.concat(left, right));
        for (uint256 i; i < venues.length; i++) {
            console.log(_venueRow(venues[i]));
        }
    }

    function _venueRow(Venue storage v) internal returns (string memory) {
        uint256 mid = _poolPriceE8(v);
        string memory left = string.concat(
            "  ",
            Fmt.padRight(v.name, 18),
            Fmt.padLeft(Fmt.commas(v.chainId), 10),
            Fmt.padLeft(_px(mid), 12),
            Fmt.padLeft(Fmt.pct(_deviationBps(v, mid)), 11)
        );
        string memory right = string.concat(
            Fmt.padLeft(_isPaused(v) ? "PAUSED" : "live", 8),
            Fmt.padLeft(_gwei(v.gasPriceWei), 14),
            Fmt.padLeft(_gwei(v.liveBaseFee), 14)
        );
        return string.concat(left, right);
    }

    function _logStrategy(Proposal memory p) internal view {
        _section("[2] STRATEGY  (deterministic baseline, no AI)");
        _kv("Active venues", string.concat(Fmt.commas(p.activeVenues), " of ", Fmt.commas(venues.length), " (paused venues skipped)"));
        if (p.activeVenues < 2) {
            _kv("Proposal", "NO_ACTION  (fewer than 2 active venues)");
            return;
        }
        _kv("Buy venue (cheapest)", string.concat(venues[p.buy].name, " @ ", _px(p.buyMidE8)));
        _kv("Sell venue (richest)", string.concat(venues[p.sell].name, " @ ", _px(p.sellMidE8)));
        _kv("Mid-price gap", Fmt.pct(_gapBps(p.buyMidE8, p.sellMidE8)));
        _kv("Round-trip LP fees", "0.60%  (0.30% per leg)");
        _kv("Size search", "ternary search on quoted gross (V4Quoter)");
        _kv("Best size", _qt(p.quoteIn));
        _kv("Quoted buy leg", string.concat(_qt(p.quoteIn), "  ->  ", _stk(p.stockOut)));
        _kv("Quoted sell leg", string.concat(_stk(p.stockOut), "  ->  ", _qt(p.quoteOut)));
        _kv("Quoted gross", string.concat(_sqt(int256(p.quoteOut) - int256(p.quoteIn)), " ", QUOTE_SYMBOL));
        _kv("Proposal", p.hasEdge ? "ARBITRAGE" : "NO_ACTION  (gap does not cover LP fees at any size)");
    }

    function _logRisk(Verdict memory v) internal pure {
        _section("[3] RISK ENGINE  (independent re-quote + fixed policy)");
        for (uint256 i; i < v.checks.length; i++) {
            Check memory c = v.checks[i];
            console.log(
                string.concat("  ", c.pass ? "[PASS] " : "[FAIL] ", Fmt.padRight(c.name, 27), c.detail)
            );
        }
        console.log("");
        _kv("Decision", v.approved ? "APPROVED" : string.concat("REJECTED  (", v.reason, ")"));
    }

    function _logExecution(Proposal memory p, Execution memory ex) internal view {
        _section("[4] EXECUTION  (fresh quote per leg, min-out = quote - 0.50%)");
        _kv(
            string.concat("Buy leg   ", venues[p.buy].name),
            string.concat(_qt(p.quoteIn), " -> ", _stk(ex.stockOut))
        );
        _kv("", string.concat("min-out ", _stk(ex.minStockOut), " | gas ", Fmt.commas(ex.gasBuy)));
        _kv(
            string.concat("Sell leg  ", venues[p.sell].name),
            string.concat(_stk(ex.stockOut), " -> ", _qt(ex.quoteOut))
        );
        _kv("", string.concat("min-out ", _qt(ex.minQuoteOut), " | gas ", Fmt.commas(ex.gasSell)));
        _kv(
            "Hook events observed",
            string.concat(Fmt.commas(ex.hookEvents), " x EquityMeshSwap (tag: equitymesh-baseline-bot)")
        );
    }

    function _logCosts(Costs memory e, Costs memory a, bool executed) internal pure {
        _section(string.concat("[5] COST BREAKDOWN  (", QUOTE_SYMBOL, ")"));
        _row3("", "ESTIMATED", executed ? "ACTUAL" : "");
        _row3("Mid-price edge (zero cost)", _sqt(e.midEdge), executed ? _sqt(a.midEdge) : "-");
        _row3("  - LP fee, buy leg (0.30%)", _cost(e.lpFeeBuy), executed ? _cost(a.lpFeeBuy) : "-");
        _row3("  - LP fee, sell leg (0.30%)", _cost(e.lpFeeSell), executed ? _cost(a.lpFeeSell) : "-");
        _row3("  - Price impact", _sqt(-e.priceImpact), executed ? _sqt(-a.priceImpact) : "-");
        _row3("= GROSS PROFIT", _sqt(e.gross), executed ? _sqt(a.gross) : "-");
        _row3("  - Gas, buy leg", _cost(e.gasQuoteBuy), executed ? _cost(a.gasQuoteBuy) : "-");
        _row3(
            "      gas units",
            Fmt.commas(e.gasUnitsBuy),
            executed ? Fmt.commas(a.gasUnitsBuy) : "-"
        );
        _row3("  - Gas, sell leg", _cost(e.gasQuoteSell), executed ? _cost(a.gasQuoteSell) : "-");
        _row3(
            "      gas units",
            Fmt.commas(e.gasUnitsSell),
            executed ? Fmt.commas(a.gasUnitsSell) : "-"
        );
        _row3("  - Rebalance reserve (10 bps)", _cost(e.rebalanceReserve), executed ? _cost(a.rebalanceReserve) : "-");
        console.log(string.concat("  ", Fmt.padRight("", 34), Fmt.padLeft("----------", 18), Fmt.padLeft(executed ? "----------" : "", 18)));
        _row3("= NET PROFIT", _sqt(e.net), executed ? _sqt(a.net) : "-");
    }

    function _logResult(Proposal memory p, Result memory r, int256[4] memory before) internal {
        int256[4] memory afterInv = _botInventory(p);
        _section("[6] RESULT");
        _kv(
            string.concat("Bot  ", venues[p.buy].name),
            _invDelta(afterInv[0] - before[0], afterInv[1] - before[1])
        );
        _kv(
            string.concat("Bot  ", venues[p.sell].name),
            _invDelta(afterInv[2] - before[2], afterInv[3] - before[3])
        );
        _kv(
            "Bot  all chains",
            _invDelta(afterInv[0] - before[0] + afterInv[2] - before[2], afterInv[1] - before[1] + afterInv[3] - before[3])
        );
        _kv(
            string.concat("Gas paid (native ETH, in ", QUOTE_CCY, ")"),
            string.concat(_cost(r.act.gasQuoteBuy + r.act.gasQuoteSell), " ", QUOTE_SYMBOL)
        );
        _kv("Net profit  estimated", string.concat(_sqt(r.est.net), " ", QUOTE_SYMBOL));
        _kv("Net profit  actual", string.concat(_sqt(r.act.net), " ", QUOTE_SYMBOL));
        _kv("Estimate error", string.concat(_sqt(r.act.net - r.est.net), " ", QUOTE_SYMBOL));
        _kv("Gap before -> after", string.concat(Fmt.pct(r.gapBeforeBps), "  ->  ", Fmt.pct(r.gapAfterBps)));
    }

    function _invDelta(int256 quoteDelta, int256 stockDelta) internal pure returns (string memory) {
        return string.concat(
            QUOTE_SYMBOL, " ", Fmt.signedUnits(quoteDelta, PriceMath.QUOTE_DECIMALS, 2), "   ", STOCK_SYMBOL, " ", Fmt.signedUnits(stockDelta, 18, 4)
        );
    }
}
