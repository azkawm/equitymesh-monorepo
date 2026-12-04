import type { BreakerState } from "../breaker/breaker";
import type { Assets } from "../config/assets";
import type { CycleOutcome, CycleResult } from "../cycle";
import type { LegResult } from "../executor/executor";
import type { Costs } from "../math/costs";
import { gapBps } from "../math/price";
import type { MarketSnapshot, OracleReading, VenueSnapshot } from "../monitor/types";
import type { RiskVerdict } from "../risk/riskEngine";

/**
 * Serialises a CycleResult into one line of logs/cycles.jsonl, following
 * docs/BOT_SPEC.md section 2: raw-unit integer strings for amounts, *E8 prices as
 * strings, ISO-8601 times, and every key present (null when not applicable).
 *
 * schemaVersion 3 (mUSDT + several US stocks): `ticker` (the stock the outcome refers to), `session`
 * (US market session), `markets` (one summary per stock), `market.ticker`, `assets.stocks`, and
 * inventory per chain with one balance per stock (`stocks.<TICKER>`). Oracle `source` is "api" or "onchain".
 * Quote amounts are mUSDT raw units (6 decimals).
 *
 * Additive in v2: venue `gas.swapGasUnits`.
 *
 * Additive fields beyond the spec: per-venue `oracle`, leg `quotedAmountOut` /
 * `simulatedAmountOut` / `hookEvents`, outcomes SIMULATED / SKIPPED.
 *
 * schemaVersion 2 (quote-token switch, mUSD -> mIDR): amount fields use neutral names
 * (quoteIn, gross, net, stockPriceE8, inventory `quote`, ...) in quote-token raw units, and
 * a top-level `assets` block names the tokens and their decimals.
 */

export const SCHEMA_VERSION = 3 as const;

const s = (v: bigint | null | undefined): string | null => (v === null || v === undefined ? null : v.toString());
const iso = (unixSec: bigint | null): string | null => (unixSec === null ? null : new Date(Number(unixSec) * 1000).toISOString());

function oracleJson(o: OracleReading) {
  return { stockPriceE8: o.stockPriceE8.toString(), ethPriceE8: o.ethPriceE8.toString(), updatedAt: iso(o.updatedAt), ageSec: o.ageSec, source: o.source, provider: o.provider ?? null };
}

function venueJson(v: VenueSnapshot) {
  return {
    chainId: v.chainId,
    name: v.name,
    blockNumber: Number(v.blockNumber),
    poolId: v.poolId,
    midPriceE8: v.midPriceE8.toString(),
    deviationBps: v.deviationBps,
    liquidity: v.liquidity.toString(),
    hook: { paused: v.hook.paused, maxQuotePerSwap: v.hook.maxQuotePerSwap.toString(), maxStockPerSwap: v.hook.maxStockPerSwap.toString() },
    stock: {
      uiMultiplier: v.stock.uiMultiplier.toString(),
      pendingUiMultiplier: s(v.stock.pendingUiMultiplier),
      pendingEffectiveAt: iso(v.stock.pendingEffectiveAt),
    },
    gas: { gasPriceWei: v.gas.gasPriceWei.toString(), l1FeeWeiPerSwap: s(v.gas.l1FeeWeiPerSwap), swapGasUnits: v.gas.swapGasUnits.toString() },
    oracle: oracleJson(v.oracle),
  };
}

function marketJson(m: MarketSnapshot | null) {
  if (!m) return null;
  return { ticker: m.ticker, oracle: m.oracle ? oracleJson(m.oracle) : null, venues: m.venues.map(venueJson), gapBps: m.gapBps };
}

function marketsJson(r: CycleResult) {
  return r.snapshots.map((s) => {
    const e = r.evaluations.find((x) => x.ticker === s.ticker);
    return {
      ticker: s.ticker,
      stockSymbol: s.stockSymbol,
      gapBps: s.gapBps,
      status: e?.status ?? null,
      reasonCode: e?.reasonCode ?? null,
      priceError: s.priceError,
    };
  });
}

function costsJson(c: Costs | null) {
  if (!c) return null;
  return {
    quoteIn: c.quoteIn.toString(),
    stockOut: c.stockOut.toString(),
    quoteOut: c.quoteOut.toString(),
    midEdge: c.midEdge.toString(),
    lpFeeBuy: c.lpFeeBuy.toString(),
    lpFeeSell: c.lpFeeSell.toString(),
    priceImpact: c.priceImpact.toString(),
    gross: c.gross.toString(),
    gasUnitsBuy: c.gasUnitsBuy.toString(),
    gasUnitsSell: c.gasUnitsSell.toString(),
    gasBuy: c.gasBuy.toString(),
    gasSell: c.gasSell.toString(),
    rebalanceReserve: c.rebalanceReserve.toString(),
    net: c.net.toString(),
  };
}

function riskJson(v: RiskVerdict | null) {
  if (!v) return null;
  return { approved: v.approved, reasonCode: v.reasonCode, checks: v.checks.map((c) => ({ ...c })) };
}

function legJson(l: LegResult) {
  return {
    side: l.side,
    chainId: l.chainId,
    attempt: l.attempt,
    status: l.status,
    txHash: l.txHash,
    amountIn: l.amountIn.toString(),
    minAmountOut: l.minAmountOut.toString(),
    amountOut: s(l.amountOut),
    deadline: l.deadline.toString(),
    gasUsed: s(l.gasUsed),
    effectiveGasPriceWei: s(l.effectiveGasPriceWei),
    l1FeeWei: s(l.l1FeeWei),
    blockNumber: l.blockNumber === null ? null : Number(l.blockNumber),
    revertReason: l.revertReason,
    quotedAmountOut: l.quotedAmountOut.toString(),
    simulatedAmountOut: s(l.simulatedAmountOut),
    hookEvents: l.hookEvents,
  };
}

/** Bot balances per chain: the quote token and ETH once, one entry per stock. */
function inventoryJson(markets: MarketSnapshot[]) {
  const byChain = new Map<number, { chainId: number; quote: string; eth: string; stocks: Record<string, string> }>();
  for (const m of markets) {
    for (const v of m.venues) {
      const row = byChain.get(v.chainId) ?? { chainId: v.chainId, quote: v.bot.quote.toString(), eth: v.bot.eth.toString(), stocks: {} };
      row.stocks[m.ticker] = v.bot.stock.toString();
      byChain.set(v.chainId, row);
    }
  }
  return [...byChain.values()];
}

/** After a trade: the traded market re-read, the others as before. */
function inventoryAfter(r: CycleResult) {
  const post = r.postSnapshot;
  if (!post) return null;
  return inventoryJson(r.snapshots.length > 0 ? r.snapshots.map((s) => (s.ticker === post.ticker ? post : s)) : [post]);
}

/** Gap between the two traded venues after execution (sell mid vs buy mid). */
function gapAfter(r: CycleResult): number | null {
  const v = r.verdict;
  const post = r.postSnapshot;
  if (!v || !post) return null;
  const buy = post.venues.find((x) => x.chainId === v.buyChainId);
  const sell = post.venues.find((x) => x.chainId === v.sellChainId);
  return buy && sell ? gapBps(buy.midPriceE8, sell.midPriceE8) : null;
}

export function toCycleRecord(r: CycleResult, cycleId: string, breaker: Pick<BreakerState, "open" | "reason">, assets: Assets) {
  const p = r.proposal;
  return {
    schemaVersion: SCHEMA_VERSION,
    cycleId,
    assets: { ...assets },
    startedAt: r.startedAt.toISOString(),
    finishedAt: r.finishedAt.toISOString(),
    mode: r.mode,
    strategy: { id: r.strategyId, role: "PRIMARY" as const },
    outcome: r.outcome,
    reasonCode: r.reasonCode,
    ticker: r.ticker,
    session: r.session ? { ...r.session } : null,
    timings: r.timings,
    markets: marketsJson(r),
    market: marketJson(r.snapshot),
    proposal: p
      ? {
          action: p.action,
          buyChainId: p.buyChainId,
          sellChainId: p.sellChainId,
          quoteIn: s(p.quoteIn),
          expectedStockOut: s(p.expectedStockOut),
          expectedQuoteOut: s(p.expectedQuoteOut),
          expectedGross: s(p.expectedGross),
          waitUntil: p.waitUntil ? p.waitUntil.toISOString() : null,
          rationale: p.rationale,
          confidence: p.confidence,
          contextUsed: p.contextUsed,
        }
      : null,
    risk: riskJson(r.verdict),
    costs: { estimated: costsJson(r.verdict?.estimated ?? null), actual: costsJson(r.execution?.actual ?? null) },
    execution: r.execution ? { legs: r.execution.legs.map(legJson), gapAfterBps: gapAfter(r) } : null,
    inventory: { before: inventoryJson(r.snapshots.length > 0 ? r.snapshots : r.snapshot ? [r.snapshot] : []), after: inventoryAfter(r) },
    shadow: null,
    breaker: { open: breaker.open, reason: breaker.reason },
    errors: r.errors,
  };
}

export type CycleRecord = ReturnType<typeof toCycleRecord>;

/** Record for a cycle that was interrupted by a crash/restart (BOT_SPEC 2.1). */
export function restartedMidCycleRecord(
  cycleId: string,
  startedAt: string,
  strategyId: string,
  mode: CycleResult["mode"],
  assets: Assets,
): CycleRecord {
  const now = new Date();
  const outcome: CycleOutcome = "FAILED";
  return {
    schemaVersion: SCHEMA_VERSION,
    cycleId,
    assets: { ...assets },
    startedAt,
    finishedAt: now.toISOString(),
    mode,
    strategy: { id: strategyId, role: "PRIMARY" },
    outcome,
    reasonCode: "BOT_RESTARTED_MID_CYCLE",
    ticker: null,
    session: null,
    timings: { monitorMs: 0, strategyMs: 0, riskMs: null, executionMs: null },
    markets: [],
    market: null,
    proposal: null,
    risk: null,
    costs: { estimated: null, actual: null },
    execution: null,
    inventory: { before: [], after: null },
    shadow: null,
    breaker: { open: false, reason: null },
    errors: [{ stage: "EXECUTION", message: "process stopped before this cycle finished; check every chain for transactions from the bot" }],
  };
}
