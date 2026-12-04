// MOCK cycle log. Hand-built records in the bot's schemaVersion 3 shape, so the
// UI can be laid out before it reads bot/logs/cycles.jsonl. Prices, balances and
// times are invented; chains, tickers and pool IDs come from the real deployment
// files. Mock legs never carry a transaction hash: there is no transaction.
import { deployments } from "../deployments";
import type { Costs, CycleRecord, InventoryRow, Leg, Outcome, RiskCheck, Venue } from "../types/cycle-record";

const QUOTE_DECIMALS = 6;
const BASE = 84532;
const UNICHAIN = 1301;
const SEPOLIA = 11155111;

const q = (usd: number) => BigInt(Math.round(usd * 1e6)).toString();
const e8 = (price: number) => BigInt(Math.round(price * 1e8)).toString();
const stock = (tokens: number) => (BigInt(Math.round(tokens * 1e6)) * 10n ** 12n).toString();
const sub = (...xs: string[]) => xs.slice(1).reduce((acc, x) => acc - BigInt(x), BigInt(xs[0])).toString();

const ASSETS: CycleRecord["assets"] = {
  quoteSymbol: "mUSDT",
  quoteDecimals: QUOTE_DECIMALS,
  stocks: ["AAPL", "MSFT", "NVDA", "ZM"].map((t) => ({ ticker: t, symbol: `m${t}`, decimals: 18 })),
};

/** Illustrative reference prices (mock stocks, not market data). */
const REF: Record<string, number> = { AAPL: 230, MSFT: 470, NVDA: 180, ZM: 80 };

const SWAP_GAS: Record<number, number> = { [BASE]: 160_000, [UNICHAIN]: 160_000, [SEPOLIA]: 300_000 };

function poolId(chainId: number, ticker: string) {
  return deployments.find((d) => d.chainId === chainId)!.stocks.find((s) => s.ticker === ticker)!.poolId;
}

type MarketOpts = { paused?: number; refAgeSec?: number; at: string };

function market(ticker: string, prices: Record<number, number>, o: MarketOpts): NonNullable<CycleRecord["market"]> {
  const ref = REF[ticker];
  const oracle = { stockPriceE8: e8(ref), ethPriceE8: e8(3000), updatedAt: o.at, ageSec: o.refAgeSec ?? 40, source: "api" as const };
  const venues: Venue[] = Object.entries(prices).map(([id, p], i) => {
    const chainId = Number(id);
    return {
      chainId,
      name: deployments.find((d) => d.chainId === chainId)!.chainName,
      blockNumber: 30_000_000 + chainId % 997 * 100 + i,
      poolId: poolId(chainId, ticker),
      midPriceE8: e8(p),
      deviationBps: Math.round(((p - ref) / ref) * 10_000),
      liquidity: "84211000000000000000000",
      hook: { paused: o.paused === chainId, maxQuotePerSwap: q(25_000), maxStockPerSwap: stock(250) },
      stock: { uiMultiplier: "1000000000000000000", pendingUiMultiplier: null, pendingEffectiveAt: null },
      gas: { gasPriceWei: chainId === SEPOLIA ? "1200000000" : "6000000", l1FeeWeiPerSwap: chainId === SEPOLIA ? "0" : "150", swapGasUnits: String(SWAP_GAS[chainId]) },
      oracle,
    };
  });
  const active = venues.filter((v) => !v.hook.paused).map((v) => Number(v.midPriceE8));
  const gapBps = active.length < 2 ? null : Math.round(((Math.max(...active) - Math.min(...active)) / Math.min(...active)) * 10_000);
  return { ticker, oracle, venues, gapBps };
}

/** Constant fee + small impact model; every field derived so the identities hold exactly. */
function costs(quoteIn: number, buy: number, sell: number, gas: { buy: number; sell: number }): Costs {
  const fee = 0.003;
  const impact = 0.0004;
  const stockOut = (quoteIn * (1 - fee) * (1 - impact)) / buy;
  const quoteOut = stockOut * sell * (1 - fee) * (1 - impact);
  const midEdge = q((quoteIn / buy) * (sell - buy));
  const lpFeeBuy = q(quoteIn * fee);
  const lpFeeSell = q(stockOut * sell * fee);
  const gross = sub(q(quoteOut), q(quoteIn));
  const rebalanceReserve = q(quoteIn * 0.001);
  return {
    quoteIn: q(quoteIn),
    stockOut: stock(stockOut),
    quoteOut: q(quoteOut),
    midEdge,
    lpFeeBuy,
    lpFeeSell,
    priceImpact: sub(midEdge, lpFeeBuy, lpFeeSell, gross),
    gross,
    gasUnitsBuy: String(gas.buy),
    gasUnitsSell: String(gas.sell),
    gasBuy: q(gas.buy === 300_000 ? 0.012 : 0.004),
    gasSell: q(gas.sell === 300_000 ? 0.012 : 0.004),
    rebalanceReserve,
    net: sub(gross, q(gas.buy === 300_000 ? 0.012 : 0.004), q(gas.sell === 300_000 ? 0.012 : 0.004), rebalanceReserve),
  };
}

/** Fills matched the quote; real gas came in under the estimate (as on the first live trade). */
function actualCosts(est: Costs): Costs {
  const used = (units: string) => (units === "300000" ? 271_884 : 135_402);
  const scale = (gas: string, units: string) => ((BigInt(gas) * BigInt(used(units))) / BigInt(units)).toString();
  const gasBuy = scale(est.gasBuy, est.gasUnitsBuy);
  const gasSell = scale(est.gasSell, est.gasUnitsSell);
  return {
    ...est,
    gasUnitsBuy: String(used(est.gasUnitsBuy)),
    gasUnitsSell: String(used(est.gasUnitsSell)),
    gasBuy,
    gasSell,
    net: sub(est.gross, gasBuy, gasSell, est.rebalanceReserve),
  };
}

type CheckInput = { refAge: number; deviation: number; notional: number; paused: boolean; net: number; gross: number; inventoryOk?: boolean };

/** The bot's eight risk checks, in engine order (bot/src/risk/riskEngine.ts). */
function checks(i: CheckInput): RiskCheck[] {
  return [
    { code: "ORACLE_STALE", name: "Oracle freshness", pass: i.refAge <= 600, value: String(i.refAge), limit: "600", detail: `max age ${i.refAge}s (limit 600s)` },
    { code: "POOL_ORACLE_DEVIATION", name: "Pool vs oracle deviation", pass: i.deviation <= 1000, value: String(i.deviation), limit: "1000", detail: `max ${(i.deviation / 100).toFixed(2)}% (limit 10.00%)` },
    { code: "SIZE_ABOVE_MAX", name: "Max notional", pass: i.notional <= 20_000, value: q(i.notional), limit: q(20_000), detail: `${i.notional.toFixed(2)} mUSDT (limit 20,000.00)` },
    { code: "INSUFFICIENT_INVENTORY", name: "Inventory available", pass: i.inventoryOk ?? true, value: null, limit: null, detail: "quote, stock and ETH cover both legs" },
    { code: "VENUE_PAUSED", name: "Venues not paused (hook)", pass: !i.paused, value: null, limit: null, detail: i.paused ? "one venue PAUSED" : "both venues live" },
    { code: "HOOK_LIMIT_EXCEEDED", name: "Within hook swap limits", pass: true, value: null, limit: null, detail: "under 25,000 mUSDT / 250 stock per swap" },
    { code: "NO_GROSS_EDGE", name: "Gross edge after LP fees", pass: i.gross > 0, value: q(i.gross), limit: "0", detail: `${i.gross.toFixed(2)} mUSDT` },
    { code: "NET_PROFIT_BELOW_MINIMUM", name: "Net profit >= minimum", pass: i.net >= 1, value: q(i.net), limit: q(1), detail: `${i.net.toFixed(2)} mUSDT (min 1.00)` },
  ];
}

const usd = (raw: string) => Number(BigInt(raw)) / 1e6;

const START_QUOTE = q(50_000);
const START_STOCK = stock(200);

/** Balances per chain; a trade moves quote and stock between the two traded chains. */
function inventory(trade?: { ticker: string; buy: number; sell: number; c: Costs }): InventoryRow[] {
  return [BASE, UNICHAIN, SEPOLIA].map((chainId) => {
    let quoteBal = BigInt(START_QUOTE);
    const stocks = Object.fromEntries(ASSETS.stocks.map((s) => [s.ticker, START_STOCK]));
    if (trade && chainId === trade.buy) {
      quoteBal -= BigInt(trade.c.quoteIn);
      stocks[trade.ticker] = (BigInt(START_STOCK) + BigInt(trade.c.stockOut)).toString();
    }
    if (trade && chainId === trade.sell) {
      quoteBal += BigInt(trade.c.quoteOut);
      stocks[trade.ticker] = (BigInt(START_STOCK) - BigInt(trade.c.stockOut)).toString();
    }
    return { chainId, quote: quoteBal.toString(), eth: "250000000000000000", stocks };
  });
}

function leg(side: "BUY" | "SELL", chainId: number, amountIn: string, out: string, status: Leg["status"], at: string, revertReason: string | null = null): Leg {
  return {
    side,
    chainId,
    attempt: 1,
    status,
    txHash: null, // mock: no transaction exists
    amountIn,
    minAmountOut: sub(out, (BigInt(out) / 200n).toString()),
    amountOut: status === "CONFIRMED" ? out : null,
    deadline: String(Math.floor(Date.parse(at) / 1000) + 120),
    gasUsed: status === "CONFIRMED" || status === "REVERTED" ? String(chainId === SEPOLIA ? 271_884 : 135_402) : null,
    effectiveGasPriceWei: status === "NOT_SENT" ? null : chainId === SEPOLIA ? "1200000000" : "6000000",
    l1FeeWei: status === "NOT_SENT" ? null : chainId === SEPOLIA ? "0" : "148",
    blockNumber: null,
    revertReason,
    quotedAmountOut: out,
    simulatedAmountOut: out,
    hookEvents: status === "CONFIRMED" ? 1 : 0,
  };
}

// ---- quiet-market gap series ------------------------------------------------
// Deterministic (seeded) so every render and test sees the same hour. Quiet gaps
// stay under QUIET_CAP_BPS, below the 60 bps round-trip LP fee, which is why the
// bot logs NO_GROSS_EDGE for them.
const QUIET_CAP_BPS = 52;
const QUIET_SHAPE: Record<string, { base: number; amp: number; period: number; phase: number }> = {
  AAPL: { base: 22, amp: 7, period: 17, phase: 0.4 },
  MSFT: { base: 12, amp: 5, period: 23, phase: 1.9 },
  NVDA: { base: 26, amp: 9, period: 13, phase: 3.1 },
  ZM: { base: 30, amp: 8, period: 19, phase: 5.2 },
};

/** mulberry32: tiny seeded PRNG, one fresh stream per (ticker, slot). */
function rand(seed: number) {
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Event cycles for a ticker; the series rises toward each one in the 45 s before it. */
let EVENTS: { ticker: string; t: number; gap: number }[] = [];

function quietGap(ticker: string, iso: string): number {
  const t = Date.parse(iso);
  const minutes = t / 60_000;
  const s = QUIET_SHAPE[ticker];
  const slot = Math.round(t / 15_000);
  const noise = (rand(slot * 31 + ticker.charCodeAt(0) * 7919) - 0.5) * 8;
  let g = s.base + s.amp * Math.sin(minutes / s.period * 2 * Math.PI + s.phase) + noise;
  for (const e of EVENTS) {
    if (e.ticker !== ticker) continue;
    const lead = e.t - t;
    if (lead > 0 && lead <= 45_000) g += (e.gap - g) * (1 - lead / 45_000) * 0.55;
  }
  return Math.max(2, Math.min(QUIET_CAP_BPS, Math.round(g)));
}

function marketsSummary(
  at: string,
  focus: string | null,
  focusGap: number | null,
  status: CycleRecord["markets"][number]["status"],
  reasonCode: string | null,
  quietStatus: CycleRecord["markets"][number]["status"] = "NO_ACTION",
): CycleRecord["markets"] {
  return ASSETS.stocks.map((s) =>
    s.ticker === focus
      ? { ticker: s.ticker, stockSymbol: s.symbol, gapBps: focusGap, status, reasonCode, priceError: null }
      : {
          ticker: s.ticker,
          stockSymbol: s.symbol,
          gapBps: quietGap(s.ticker, at),
          status: quietStatus,
          reasonCode: quietStatus === null ? null : "NO_GROSS_EDGE",
          priceError: null,
        },
  );
}

type Spec = {
  id: string;
  at: string; // start time, UTC
  mode: CycleRecord["mode"];
  ticker: string | null;
  outcome: Outcome;
  reasonCode: string;
  prices?: Record<number, number>;
  route?: { buy: number; sell: number; quoteIn: number };
  marketOpts?: Partial<MarketOpts>;
  legs?: (c: Costs, at: string) => Leg[];
  actual?: boolean;
  gapAfterBps?: number;
  breaker?: CycleRecord["breaker"];
  errors?: CycleRecord["errors"];
  priceError?: string;
};

function build(s: Spec): CycleRecord {
  const finishedAt = new Date(Date.parse(s.at) + (s.legs ? 9_200 : 3_900)).toISOString();
  const m = s.ticker && s.prices ? market(s.ticker, s.prices, { at: s.at, ...s.marketOpts }) : null;
  const est = m && s.route ? costs(s.route.quoteIn, s.prices![s.route.buy], s.prices![s.route.sell], { buy: SWAP_GAS[s.route.buy], sell: SWAP_GAS[s.route.sell] }) : null;
  const legs = est && s.legs ? s.legs(est, s.at) : null;
  const risk =
    m && s.route && est
      ? (() => {
          const cs = checks({
            refAge: m.oracle!.ageSec,
            deviation: Math.max(...m.venues.map((v) => Math.abs(v.deviationBps))),
            notional: s.route!.quoteIn,
            paused: m.venues.some((v) => v.hook.paused && (v.chainId === s.route!.buy || v.chainId === s.route!.sell)),
            net: usd(est.net),
            gross: usd(est.gross),
          });
          const first = cs.find((c) => !c.pass);
          return { approved: !first, reasonCode: first?.code ?? "APPROVED", checks: cs };
        })()
      : null;
  const evalStatus = s.outcome === "NO_ACTION" ? "NO_ACTION" : s.outcome === "REJECTED" ? "REJECTED" : s.outcome === "FAILED" ? "FAILED" : "APPROVED";

  return {
    schemaVersion: 3,
    cycleId: s.id,
    assets: ASSETS,
    startedAt: s.at,
    finishedAt,
    mode: s.mode,
    strategy: { id: "baseline-v1", role: "PRIMARY" },
    outcome: s.outcome,
    reasonCode: s.reasonCode,
    ticker: s.ticker,
    session: { state: "OPEN", reason: "REGULAR_HOURS", nyDate: "2026-12-04", nyTime: `${String(Number(s.at.slice(11, 13)) - 5).padStart(2, "0")}:${s.at.slice(14, 16)}` },
    timings: { monitorMs: 1_840, strategyMs: 410, riskMs: risk ? 380 : null, executionMs: legs ? 4_950 : null },
    // halted cycles still monitor every market (BOT_SPEC §3.4), they just do not evaluate
    markets:
      s.outcome === "HALTED"
        ? marketsSummary(s.at, null, null, null, null, null)
        : marketsSummary(s.at, s.ticker, m?.gapBps ?? null, evalStatus, s.reasonCode),
    market: m,
    proposal: m
      ? {
          action: s.route ? "ARBITRAGE" : "NO_ACTION",
          buyChainId: s.route?.buy ?? null,
          sellChainId: s.route?.sell ?? null,
          quoteIn: est?.quoteIn ?? null,
          expectedStockOut: est?.stockOut ?? null,
          expectedQuoteOut: est?.quoteOut ?? null,
          expectedGross: est?.gross ?? null,
          waitUntil: null,
          rationale: s.route ? "buy cheapest, sell richest; size maximises quoted gross" : "no venue pair clears LP fees",
          confidence: null,
          contextUsed: [],
        }
      : null,
    risk,
    costs: { estimated: est, actual: s.actual && est ? actualCosts(est) : null },
    execution: legs ? { legs, gapAfterBps: s.gapAfterBps ?? null } : null,
    inventory: {
      before: inventory(),
      after: s.actual && est && s.route && s.ticker ? inventory({ ticker: s.ticker, buy: s.route.buy, sell: s.route.sell, c: est }) : null,
    },
    shadow: null,
    breaker: s.breaker ?? { open: false, reason: null },
    errors: s.errors ?? [],
  };
}

const halted = (id: string, at: string): Spec => ({
  id,
  at,
  mode: "LIVE",
  ticker: null,
  outcome: "HALTED",
  reasonCode: "CIRCUIT_BREAKER_OPEN",
  breaker: { open: true, reason: "UNRESOLVED_PARTIAL" },
});

const SPECS: Spec[] = [
  {
    id: "mock-0001",
    at: "2026-12-04T14:45:02.000Z",
    mode: "DRY_RUN",
    ticker: "NVDA",
    outcome: "SIMULATED",
    reasonCode: "APPROVED",
    prices: { [BASE]: 182.1, [UNICHAIN]: 179.4, [SEPOLIA]: 180.2 },
    route: { buy: UNICHAIN, sell: BASE, quoteIn: 4_000 },
    legs: (c, at) => [leg("BUY", UNICHAIN, c.quoteIn, c.stockOut, "NOT_SENT", at), leg("SELL", BASE, c.stockOut, c.quoteOut, "NOT_SENT", at)],
  },
  { id: "mock-0002", at: "2026-12-04T15:00:04.000Z", mode: "LIVE", ticker: "NVDA", outcome: "NO_ACTION", reasonCode: "NO_GROSS_EDGE", prices: { [BASE]: 180.3, [UNICHAIN]: 180.1, [SEPOLIA]: 180.2 } },
  {
    id: "mock-0003",
    at: "2026-12-04T15:01:19.000Z",
    mode: "LIVE",
    ticker: "AAPL",
    outcome: "REJECTED",
    reasonCode: "NET_PROFIT_BELOW_MINIMUM",
    // spread clears LP fees (gross > 0) but not the reserve plus the 1 mUSDT minimum
    prices: { [BASE]: 230.9, [UNICHAIN]: 229.0, [SEPOLIA]: 230.1 },
    route: { buy: UNICHAIN, sell: BASE, quoteIn: 600 },
  },
  {
    id: "mock-0004",
    at: "2026-12-04T15:03:11.000Z",
    mode: "LIVE",
    ticker: "NVDA",
    outcome: "EXECUTED",
    reasonCode: "APPROVED",
    prices: { [BASE]: 182.4, [UNICHAIN]: 179.3, [SEPOLIA]: 180.5 },
    route: { buy: UNICHAIN, sell: BASE, quoteIn: 6_000 },
    legs: (c, at) => [leg("BUY", UNICHAIN, c.quoteIn, c.stockOut, "CONFIRMED", at), leg("SELL", BASE, c.stockOut, c.quoteOut, "CONFIRMED", at)],
    actual: true,
    gapAfterBps: 61,
  },
  { id: "mock-0005", at: "2026-12-04T15:04:30.000Z", mode: "LIVE", ticker: "MSFT", outcome: "NO_ACTION", reasonCode: "NO_GROSS_EDGE", prices: { [BASE]: 470.2, [UNICHAIN]: 469.9, [SEPOLIA]: 470.4 } },
  {
    id: "mock-0006",
    at: "2026-12-04T15:06:02.000Z",
    mode: "LIVE",
    ticker: "ZM",
    outcome: "REJECTED",
    reasonCode: "ORACLE_STALE",
    prices: { [BASE]: 81.6, [UNICHAIN]: 79.7, [SEPOLIA]: 80.1 },
    route: { buy: UNICHAIN, sell: BASE, quoteIn: 3_000 },
    marketOpts: { refAgeSec: 720 },
  },
  {
    id: "mock-0007",
    at: "2026-12-04T15:07:44.000Z",
    mode: "LIVE",
    ticker: "AAPL",
    outcome: "EXECUTED",
    reasonCode: "APPROVED",
    prices: { [BASE]: 233.2, [UNICHAIN]: 230.6, [SEPOLIA]: 229.1 },
    route: { buy: SEPOLIA, sell: BASE, quoteIn: 8_000 },
    legs: (c, at) => [leg("BUY", SEPOLIA, c.quoteIn, c.stockOut, "CONFIRMED", at), leg("SELL", BASE, c.stockOut, c.quoteOut, "CONFIRMED", at)],
    actual: true,
    gapAfterBps: 58,
  },
  {
    id: "mock-0008",
    at: "2026-12-04T15:09:05.000Z",
    mode: "LIVE",
    ticker: "MSFT",
    outcome: "REJECTED",
    reasonCode: "POOL_ORACLE_DEVIATION",
    prices: { [BASE]: 522.0, [UNICHAIN]: 470.5, [SEPOLIA]: 470.1 },
    route: { buy: SEPOLIA, sell: BASE, quoteIn: 5_000 },
  },
  {
    id: "mock-0009",
    at: "2026-12-04T15:10:12.000Z",
    mode: "LIVE",
    ticker: "ZM",
    outcome: "FAILED",
    reasonCode: "PRICE_SOURCE_ERROR",
    errors: [{ stage: "MONITOR", message: "price API: GET /ZM timed out after 5000 ms" }],
  },
  {
    id: "mock-0010",
    at: "2026-12-04T15:12:03.000Z",
    mode: "LIVE",
    ticker: "NVDA",
    outcome: "PARTIAL",
    reasonCode: "LEG_FAILED",
    prices: { [BASE]: 182.9, [UNICHAIN]: 179.6, [SEPOLIA]: 180.4 },
    route: { buy: UNICHAIN, sell: BASE, quoteIn: 6_000 },
    legs: (c, at) => [
      leg("BUY", UNICHAIN, c.quoteIn, c.stockOut, "CONFIRMED", at),
      leg("SELL", BASE, c.stockOut, c.quoteOut, "REVERTED", at, "SwapsPaused"),
    ],
    breaker: { open: true, reason: "UNRESOLVED_PARTIAL" },
    errors: [{ stage: "EXECUTION", message: "sell leg reverted on Base Sepolia (SwapsPaused); retry skipped: venue paused" }],
  },
  halted("mock-0011", "2026-12-04T15:12:18.000Z"),
  halted("mock-0012", "2026-12-04T15:12:33.000Z"),
];

// The hand-built events above, with the gap each one saw; quiet cycles lead into them.
EVENTS = SPECS.filter((s) => s.ticker && s.prices).map((s) => ({
  ticker: s.ticker!,
  t: Date.parse(s.at),
  gap: market(s.ticker!, s.prices!, { at: s.at }).gapBps ?? 0,
}));

// Quiet cycles every 15 s from 14:15 to 15:12 UTC, around the events. Each one
// evaluates the stock with the widest gap and finds no edge after LP fees.
const SERIES_START = Date.parse("2026-12-04T14:15:00.000Z");
const SERIES_END = Date.parse("2026-12-04T15:12:00.000Z");
const LIVE_FROM = Date.parse("2026-12-04T15:00:00.000Z");
const CHAINS = [BASE, UNICHAIN, SEPOLIA];

const quietSpecs: Spec[] = [];
for (let t = SERIES_START, n = 0; t <= SERIES_END; t += 15_000, n++) {
  if (SPECS.some((s) => Math.abs(Date.parse(s.at) - t) < 8_000)) continue;
  const at = new Date(t).toISOString();
  const gaps = ASSETS.stocks.map((s) => ({ ticker: s.ticker, gap: quietGap(s.ticker, at) }));
  const focus = gaps.reduce((a, b) => (b.gap > a.gap ? b : a));
  const low = REF[focus.ticker] * (1 - focus.gap / 20_000);
  const high = low * (1 + focus.gap / 10_000);
  const [cheap, rich, mid] = [CHAINS[n % 3], CHAINS[(n + 1) % 3], CHAINS[(n + 2) % 3]];
  quietSpecs.push({
    id: `mock-q${at.slice(11, 19).replaceAll(":", "")}`,
    at,
    mode: t < LIVE_FROM ? "DRY_RUN" : "LIVE",
    ticker: focus.ticker,
    outcome: "NO_ACTION",
    reasonCode: "NO_GROSS_EDGE",
    prices: { [cheap]: low, [rich]: high, [mid]: (low + high) / 2 },
  });
}

const records = [...SPECS, ...quietSpecs].map(build).sort((a, b) => a.startedAt.localeCompare(b.startedAt));

// Fixup for mock-0009: the price API failed, so the market summary carries the error.
const failed = records.find((r) => r.cycleId === "mock-0009")!;
failed.markets = failed.markets.map((m) => (m.ticker === "ZM" ? { ...m, gapBps: null, status: "FAILED", reasonCode: "PRICE_SOURCE_ERROR", priceError: "timeout" } : m));

/** Oldest first, like the file on disk. */
export const MOCK_CYCLES: CycleRecord[] = records;
