import type { InValue, Row } from "@libsql/client";
import type { Db } from "./client";
import type { CycleRecordJson, MarketViewJson } from "./types";

/**
 * Read queries behind the web API. Results are plain JSON: times as ISO strings, quote amounts
 * (mUSDT) as raw-unit integer strings, prices as 8-decimal integer strings. Lists are newest
 * first and paginated by `before` (an ISO time or unix ms); `nextBefore` is null on the last page.
 */

export const MAX_LIMIT = 500;

const iso = (msValue: unknown) => (msValue === null || msValue === undefined ? null : new Date(Number(msValue)).toISOString());
const str = (v: unknown) => (v === null || v === undefined ? null : String(v));
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const bool = (v: unknown) => (v === null || v === undefined ? null : Number(v) === 1);

export function clampLimit(limit: number | undefined, fallback = 50): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

/** ISO time or unix ms -> unix ms. */
export function toMs(v: string | number | undefined | null): number | null {
  if (v === undefined || v === null || v === "") return null;
  if (typeof v === "number") return v;
  if (/^\d+$/.test(v)) return Number(v);
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`invalid time: ${v}`);
  return t;
}

class Where {
  parts: string[] = [];
  args: InValue[] = [];
  add(sql: string, ...args: InValue[]) {
    this.parts.push(sql);
    this.args.push(...args);
    return this;
  }
  get sql() {
    return this.parts.length ? `WHERE ${this.parts.join(" AND ")}` : "";
  }
}

// ---------------------------------------------------------------------------------------------
// cycles
// ---------------------------------------------------------------------------------------------

export interface CycleSummary {
  cycleId: string;
  startedAt: string;
  finishedAt: string;
  mode: string;
  strategy: string;
  outcome: string;
  reasonCode: string | null;
  ticker: string | null;
  session: { state: string; reason: string | null } | null;
  gapBps: number | null;
  proposalAction: string | null;
  approved: boolean | null;
  buyChainId: number | null;
  sellChainId: number | null;
  quoteIn: string | null;
  expectedGross: string | null;
  estimatedNet: string | null;
  actualNet: string | null;
  gapAfterBps: number | null;
  timings: { monitorMs: number | null; strategyMs: number | null; riskMs: number | null; executionMs: number | null };
  breakerOpen: boolean;
  errorCount: number;
}

const CYCLE_COLUMNS = `cycle_id, started_at, finished_at, mode, strategy, outcome, reason_code, ticker, session_state, session_reason,
  gap_bps, proposal_action, approved, buy_chain_id, sell_chain_id, quote_in, expected_gross, est_net, actual_net, gap_after_bps,
  monitor_ms, strategy_ms, risk_ms, execution_ms, breaker_open, error_count`;

function cycleSummary(r: Row): CycleSummary {
  return {
    cycleId: String(r.cycle_id),
    startedAt: iso(r.started_at)!,
    finishedAt: iso(r.finished_at)!,
    mode: String(r.mode),
    strategy: String(r.strategy),
    outcome: String(r.outcome),
    reasonCode: str(r.reason_code),
    ticker: str(r.ticker),
    session: r.session_state === null ? null : { state: String(r.session_state), reason: str(r.session_reason) },
    gapBps: num(r.gap_bps),
    proposalAction: str(r.proposal_action),
    approved: bool(r.approved),
    buyChainId: num(r.buy_chain_id),
    sellChainId: num(r.sell_chain_id),
    quoteIn: str(r.quote_in),
    expectedGross: str(r.expected_gross),
    estimatedNet: str(r.est_net),
    actualNet: str(r.actual_net),
    gapAfterBps: num(r.gap_after_bps),
    timings: { monitorMs: num(r.monitor_ms), strategyMs: num(r.strategy_ms), riskMs: num(r.risk_ms), executionMs: num(r.execution_ms) },
    breakerOpen: Number(r.breaker_open) === 1,
    errorCount: Number(r.error_count),
  };
}

export interface Page<T> {
  items: T[];
  nextBefore: string | null;
}

function page<T extends { startedAt: string }>(items: T[], limit: number): Page<T> {
  return { items, nextBefore: items.length === limit ? items[items.length - 1]!.startedAt : null };
}

export interface CycleFilter {
  ticker?: string;
  outcome?: string;
  mode?: string;
  before?: string | number;
  limit?: number;
}

export async function listCycles(db: Db, f: CycleFilter = {}): Promise<Page<CycleSummary>> {
  const limit = clampLimit(f.limit);
  const w = new Where();
  if (f.ticker) w.add("ticker = ?", f.ticker);
  if (f.outcome) w.add("outcome = ?", f.outcome);
  if (f.mode) w.add("mode = ?", f.mode);
  const before = toMs(f.before);
  if (before !== null) w.add("started_at < ?", before);
  const rs = await db.execute({ sql: `SELECT ${CYCLE_COLUMNS} FROM cycles ${w.sql} ORDER BY started_at DESC LIMIT ?`, args: [...w.args, limit] });
  return page(rs.rows.map(cycleSummary), limit);
}

/** The full cycles.jsonl record, or null. */
export async function getCycle(db: Db, cycleId: string): Promise<CycleRecordJson | null> {
  const rs = await db.execute({ sql: `SELECT record FROM cycles WHERE cycle_id = ?`, args: [cycleId] });
  return rs.rows.length ? (JSON.parse(String(rs.rows[0]!.record)) as CycleRecordJson) : null;
}

// ---------------------------------------------------------------------------------------------
// trades
// ---------------------------------------------------------------------------------------------

export interface LegRow {
  side: string;
  attempt: number;
  chainId: number;
  status: string;
  txHash: string | null;
  amountIn: string;
  minAmountOut: string;
  amountOut: string | null;
  quotedAmountOut: string;
  gasUsed: number | null;
  effectiveGasPriceWei: string | null;
  l1FeeWei: string | null;
  blockNumber: number | null;
  revertReason: string | null;
}

export interface Trade extends CycleSummary {
  legs: LegRow[];
}

/** Cycles that sent (or, in dry run, simulated) swap legs, with their legs. */
export async function listTrades(db: Db, f: Omit<CycleFilter, "outcome"> = {}): Promise<Page<Trade>> {
  const limit = clampLimit(f.limit);
  const w = new Where().add("EXISTS (SELECT 1 FROM legs l WHERE l.cycle_id = cycles.cycle_id)");
  if (f.ticker) w.add("ticker = ?", f.ticker);
  if (f.mode) w.add("mode = ?", f.mode);
  const before = toMs(f.before);
  if (before !== null) w.add("started_at < ?", before);
  const rs = await db.execute({ sql: `SELECT ${CYCLE_COLUMNS} FROM cycles ${w.sql} ORDER BY started_at DESC LIMIT ?`, args: [...w.args, limit] });
  const cycles = rs.rows.map(cycleSummary);
  if (cycles.length === 0) return { items: [], nextBefore: null };

  const ids = cycles.map((c) => c.cycleId);
  const legs = await db.execute({
    sql: `SELECT * FROM legs WHERE cycle_id IN (${ids.map(() => "?").join(", ")}) ORDER BY cycle_id, attempt, side`,
    args: ids,
  });
  const byCycle = new Map<string, LegRow[]>();
  for (const l of legs.rows) {
    const list = byCycle.get(String(l.cycle_id)) ?? [];
    list.push({
      side: String(l.side),
      attempt: Number(l.attempt),
      chainId: Number(l.chain_id),
      status: String(l.status),
      txHash: str(l.tx_hash),
      amountIn: String(l.amount_in),
      minAmountOut: String(l.min_amount_out),
      amountOut: str(l.amount_out),
      quotedAmountOut: String(l.quoted_amount_out),
      gasUsed: num(l.gas_used),
      effectiveGasPriceWei: str(l.effective_gas_price_wei),
      l1FeeWei: str(l.l1_fee_wei),
      blockNumber: num(l.block_number),
      revertReason: str(l.revert_reason),
    });
    byCycle.set(String(l.cycle_id), list);
  }
  return page(
    cycles.map((c) => ({ ...c, legs: byCycle.get(c.cycleId) ?? [] })),
    limit,
  );
}

// ---------------------------------------------------------------------------------------------
// metrics (docs/BOT_SPEC.md section 2.4)
// ---------------------------------------------------------------------------------------------

export interface MetricsFilter {
  /** Window start (ISO or unix ms); default: all time. */
  since?: string | number;
  ticker?: string;
  mode?: string;
}

export interface Metrics {
  since: string | null;
  cycles: number;
  byOutcome: Record<string, number>;
  /** Cycles with no trade, by reason (MARKET_CLOSED, NO_GROSS_EDGE, ...). */
  noActionByReason: Record<string, number>;
  opportunities: number;
  approved: number;
  rejected: number;
  rejectionsByReason: Record<string, number>;
  execution: {
    /** LIVE cycles that sent legs */
    attempted: number;
    executed: number;
    partial: number;
    failed: number;
    /** executed / attempted, null without attempts */
    successRate: number | null;
    simulated: number;
  };
  pnl: {
    /** LIVE + EXECUTED trades */
    trades: number;
    estimatedNet: string;
    actualNet: string;
  };
  latency: { avgDecisionMs: number | null; maxDecisionMs: number | null };
  gap: { avgBeforeBps: number | null; avgAfterBps: number | null };
  perStock: { ticker: string; evaluations: number; opportunities: number; trades: number; actualNet: string; lastGapBps: number | null }[];
}

const counts = (rows: Row[], key = "k") => Object.fromEntries(rows.map((r) => [String(r[key] ?? "null"), Number(r.n)]));

export async function getMetrics(db: Db, f: MetricsFilter = {}): Promise<Metrics> {
  const since = toMs(f.since);
  const w = new Where();
  if (since !== null) w.add("started_at >= ?", since);
  if (f.ticker) w.add("ticker = ?", f.ticker);
  if (f.mode) w.add("mode = ?", f.mode);
  const and = (extra: string) => (w.sql ? `${w.sql} AND ${extra}` : `WHERE ${extra}`);
  const q = (sql: string, args: InValue[] = w.args) => db.execute({ sql, args });

  const [total, outcome, noAction, approval, rejections, exec, pnl, latency, gap] = await Promise.all([
    q(`SELECT COUNT(*) AS n FROM cycles ${w.sql}`),
    q(`SELECT outcome AS k, COUNT(*) AS n FROM cycles ${w.sql} GROUP BY outcome`),
    q(`SELECT reason_code AS k, COUNT(*) AS n FROM cycles ${and("outcome = 'NO_ACTION'")} GROUP BY reason_code ORDER BY n DESC`),
    q(`SELECT SUM(proposal_action = 'ARBITRAGE') AS opp, SUM(approved = 1) AS ok, SUM(approved = 0) AS rej FROM cycles ${w.sql}`),
    q(`SELECT reason_code AS k, COUNT(*) AS n FROM cycles ${and("approved = 0")} GROUP BY reason_code ORDER BY n DESC`),
    q(`SELECT
         SUM(mode = 'LIVE' AND EXISTS (SELECT 1 FROM legs l WHERE l.cycle_id = cycles.cycle_id)) AS attempted,
         SUM(mode = 'LIVE' AND outcome = 'EXECUTED') AS executed,
         SUM(mode = 'LIVE' AND outcome = 'PARTIAL') AS partial,
         SUM(mode = 'LIVE' AND outcome = 'FAILED' AND EXISTS (SELECT 1 FROM legs l WHERE l.cycle_id = cycles.cycle_id)) AS failed,
         SUM(outcome = 'SIMULATED') AS simulated
       FROM cycles ${w.sql}`),
    q(`SELECT COUNT(*) AS n, COALESCE(SUM(est_net), 0) AS est, COALESCE(SUM(actual_net), 0) AS act FROM cycles ${and("mode = 'LIVE' AND outcome = 'EXECUTED'")}`),
    q(`SELECT AVG(monitor_ms + strategy_ms + COALESCE(risk_ms, 0)) AS avg, MAX(monitor_ms + strategy_ms + COALESCE(risk_ms, 0)) AS max
       FROM cycles ${and("proposal_action IS NOT NULL")}`),
    q(`SELECT AVG(gap_bps) AS before, AVG(gap_after_bps) AS after FROM cycles ${and("outcome = 'EXECUTED' AND gap_after_bps IS NOT NULL")}`),
  ]);

  // per stock, from the per-cycle evaluations (every stock is evaluated, only one trades)
  const ew = new Where();
  if (since !== null) ew.add("e.started_at >= ?", since);
  if (f.ticker) ew.add("e.ticker = ?", f.ticker);
  if (f.mode) ew.add("c.mode = ?", f.mode);
  const per = await db.execute({
    sql: `SELECT e.ticker AS ticker, COUNT(*) AS evaluations,
            SUM(e.status IN ('APPROVED', 'REJECTED')) AS opportunities,
            SUM(c.ticker = e.ticker AND c.mode = 'LIVE' AND c.outcome = 'EXECUTED') AS trades,
            COALESCE(SUM(CASE WHEN c.ticker = e.ticker AND c.mode = 'LIVE' AND c.outcome = 'EXECUTED' THEN c.actual_net END), 0) AS net,
            (SELECT e2.gap_bps FROM market_evals e2 WHERE e2.ticker = e.ticker ORDER BY e2.started_at DESC LIMIT 1) AS last_gap
          FROM market_evals e JOIN cycles c ON c.cycle_id = e.cycle_id ${ew.sql}
          GROUP BY e.ticker ORDER BY e.ticker`,
    args: ew.args,
  });

  const a = approval.rows[0]!;
  const x = exec.rows[0]!;
  const attempted = Number(x.attempted ?? 0);
  const executed = Number(x.executed ?? 0);
  return {
    since: iso(since),
    cycles: Number(total.rows[0]!.n),
    byOutcome: counts(outcome.rows),
    noActionByReason: counts(noAction.rows),
    opportunities: Number(a.opp ?? 0),
    approved: Number(a.ok ?? 0),
    rejected: Number(a.rej ?? 0),
    rejectionsByReason: counts(rejections.rows),
    execution: {
      attempted,
      executed,
      partial: Number(x.partial ?? 0),
      failed: Number(x.failed ?? 0),
      successRate: attempted > 0 ? executed / attempted : null,
      simulated: Number(x.simulated ?? 0),
    },
    pnl: { trades: Number(pnl.rows[0]!.n), estimatedNet: String(pnl.rows[0]!.est), actualNet: String(pnl.rows[0]!.act) },
    latency: { avgDecisionMs: num(latency.rows[0]!.avg) === null ? null : Math.round(Number(latency.rows[0]!.avg)), maxDecisionMs: num(latency.rows[0]!.max) },
    gap: {
      avgBeforeBps: num(gap.rows[0]!.before) === null ? null : Math.round(Number(gap.rows[0]!.before)),
      avgAfterBps: num(gap.rows[0]!.after) === null ? null : Math.round(Number(gap.rows[0]!.after)),
    },
    perStock: per.rows.map((r) => ({
      ticker: String(r.ticker),
      evaluations: Number(r.evaluations),
      opportunities: Number(r.opportunities ?? 0),
      trades: Number(r.trades ?? 0),
      actualNet: String(r.net),
      lastGapBps: num(r.last_gap),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// live state
// ---------------------------------------------------------------------------------------------

export interface MarketLatest {
  ticker: string;
  updatedAt: string;
  cycleId: string;
  view: MarketViewJson;
}

export async function latestMarkets(db: Db): Promise<MarketLatest[]> {
  const rs = await db.execute(`SELECT ticker, updated_at, cycle_id, view FROM market_latest ORDER BY ticker`);
  return rs.rows.map((r) => ({
    ticker: String(r.ticker),
    updatedAt: iso(r.updated_at)!,
    cycleId: String(r.cycle_id),
    view: JSON.parse(String(r.view)) as MarketViewJson,
  }));
}

export interface InventorySnapshot {
  cycleId: string;
  at: string;
  /** "after" when the latest cycle traded, else "before" */
  phase: "before" | "after";
  chains: { chainId: number; quote: string; ethWei: string; stocks: Record<string, string> }[];
}

/** Bot balances per chain from the most recent cycle that recorded them. */
export async function latestInventory(db: Db): Promise<InventorySnapshot | null> {
  const last = await db.execute(
    `SELECT cycle_id, started_at, MAX(phase = 'after') AS has_after FROM inventory
     WHERE cycle_id = (SELECT cycle_id FROM inventory ORDER BY started_at DESC LIMIT 1) GROUP BY cycle_id`,
  );
  if (last.rows.length === 0) return null;
  const r0 = last.rows[0]!;
  const phase = Number(r0.has_after) === 1 ? "after" : "before";
  const rows = await db.execute({
    sql: `SELECT chain_id, quote, eth_wei, stocks FROM inventory WHERE cycle_id = ? AND phase = ? ORDER BY chain_id`,
    args: [String(r0.cycle_id), phase],
  });
  return {
    cycleId: String(r0.cycle_id),
    at: iso(r0.started_at)!,
    phase,
    chains: rows.rows.map((r) => ({
      chainId: Number(r.chain_id),
      quote: String(r.quote),
      ethWei: String(r.eth_wei),
      stocks: JSON.parse(String(r.stocks)) as Record<string, string>,
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// reference prices
// ---------------------------------------------------------------------------------------------

export interface ReferencePricePoint {
  observedAt: string;
  priceE8: string;
  source: string;
  provider: string | null;
}

export async function referencePrices(
  db: Db,
  f: { ticker: string; from?: string | number; to?: string | number; limit?: number },
): Promise<ReferencePricePoint[]> {
  const w = new Where().add("ticker = ?", f.ticker);
  const from = toMs(f.from);
  const to = toMs(f.to);
  if (from !== null) w.add("observed_at_sec >= ?", Math.floor(from / 1000));
  if (to !== null) w.add("observed_at_sec <= ?", Math.floor(to / 1000));
  const rs = await db.execute({
    sql: `SELECT observed_at_sec, price_e8, source, provider FROM reference_prices ${w.sql} ORDER BY observed_at_sec DESC LIMIT ?`,
    args: [...w.args, clampLimit(f.limit, MAX_LIMIT)],
  });
  return rs.rows
    .map((r) => ({
      observedAt: new Date(Number(r.observed_at_sec) * 1000).toISOString(),
      priceE8: String(r.price_e8),
      source: String(r.source),
      provider: str(r.provider),
    }))
    .reverse();
}

// ---------------------------------------------------------------------------------------------
// status
// ---------------------------------------------------------------------------------------------

export interface BotStatus {
  lastCycle: CycleSummary | null;
  cycleCount: number;
  firstCycleAt: string | null;
}

export async function botStatus(db: Db): Promise<BotStatus> {
  const [last, agg] = await Promise.all([
    db.execute(`SELECT ${CYCLE_COLUMNS} FROM cycles ORDER BY started_at DESC LIMIT 1`),
    db.execute(`SELECT COUNT(*) AS n, MIN(started_at) AS first FROM cycles`),
  ]);
  return {
    lastCycle: last.rows.length ? cycleSummary(last.rows[0]!) : null,
    cycleCount: Number(agg.rows[0]!.n),
    firstCycleAt: iso(agg.rows[0]!.first),
  };
}

/** Cycles newer than `afterMs` (oldest first), for the live event stream. */
export async function cyclesAfter(db: Db, afterMs: number, limit = 50): Promise<CycleSummary[]> {
  const rs = await db.execute({
    sql: `SELECT ${CYCLE_COLUMNS} FROM cycles WHERE finished_at > ? ORDER BY finished_at ASC LIMIT ?`,
    args: [afterMs, clampLimit(limit)],
  });
  return rs.rows.map(cycleSummary);
}
