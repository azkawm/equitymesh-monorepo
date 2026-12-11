import type { InStatement } from "@libsql/client";
import type { Db } from "./client";
import type { CycleRecordJson, InventoryRowJson, MarketViewJson } from "./types";

/** Raw-unit integer string -> number for INTEGER columns (quote amounts stay far below 2^53). */
const int = (v: string | number | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));
const ms = (iso: string) => {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error(`invalid time: ${iso}`);
  return t;
};
const secFromIso = (iso: string | null) => (iso === null ? null : Math.floor(ms(iso) / 1000));

function inventoryStatements(r: CycleRecordJson, phase: "before" | "after", rows: InventoryRowJson[], at: number): InStatement[] {
  return rows.map((x) => ({
    sql: `INSERT OR IGNORE INTO inventory (cycle_id, phase, chain_id, started_at, quote, eth_wei, stocks) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [r.cycleId, phase, x.chainId, at, int(x.quote), x.eth, JSON.stringify(x.stocks)],
  }));
}

function referenceStatement(ticker: string, o: NonNullable<MarketViewJson["reference"]>, seenAt: number): InStatement | null {
  const observed = secFromIso(o.updatedAt);
  if (observed === null) return null;
  return {
    sql: `INSERT OR IGNORE INTO reference_prices (ticker, observed_at_sec, price_e8, source, provider, first_seen_at) VALUES (?, ?, ?, ?, ?, ?)`,
    args: [ticker, observed, int(o.stockPriceE8), o.source, o.provider ?? null, seenAt],
  };
}

/** Statements for one cycle record. Idempotent: re-recording the same cycleId changes nothing. */
export function cycleStatements(r: CycleRecordJson): InStatement[] {
  const at = ms(r.startedAt);
  const est = r.costs.estimated;
  const act = r.costs.actual;
  const p = r.proposal;
  const out: InStatement[] = [
    {
      sql: `INSERT OR IGNORE INTO cycles (
        cycle_id, schema_version, started_at, finished_at, mode, strategy, outcome, reason_code, ticker,
        session_state, session_reason, gap_bps, proposal_action, approved, buy_chain_id, sell_chain_id,
        quote_in, expected_gross, est_net, actual_net, gap_after_bps,
        monitor_ms, strategy_ms, risk_ms, execution_ms, breaker_open, error_count, record
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        r.cycleId,
        r.schemaVersion,
        at,
        ms(r.finishedAt),
        r.mode,
        r.strategy.id,
        r.outcome,
        r.reasonCode,
        r.ticker,
        r.session?.state ?? null,
        r.session?.reason ?? null,
        r.market?.gapBps ?? null,
        p?.action ?? null,
        r.risk ? (r.risk.approved ? 1 : 0) : null,
        p?.buyChainId ?? null,
        p?.sellChainId ?? null,
        int(p?.quoteIn),
        int(p?.expectedGross),
        int(est?.net),
        int(act?.net),
        r.execution?.gapAfterBps ?? null,
        r.timings.monitorMs,
        r.timings.strategyMs,
        r.timings.riskMs,
        r.timings.executionMs,
        r.breaker.open ? 1 : 0,
        r.errors.length,
        JSON.stringify(r),
      ],
    },
  ];
  for (const m of r.markets) {
    out.push({
      sql: `INSERT OR IGNORE INTO market_evals (cycle_id, ticker, started_at, stock_symbol, gap_bps, status, reason_code, price_error) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [r.cycleId, m.ticker, at, m.stockSymbol, m.gapBps, m.status, m.reasonCode, m.priceError],
    });
  }
  for (const l of r.execution?.legs ?? []) {
    out.push({
      sql: `INSERT OR IGNORE INTO legs (
        cycle_id, side, attempt, started_at, ticker, chain_id, status, tx_hash, amount_in, min_amount_out, amount_out,
        quoted_amount_out, gas_used, effective_gas_price_wei, l1_fee_wei, block_number, revert_reason
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [
        r.cycleId, l.side, l.attempt, at, r.ticker, l.chainId, l.status, l.txHash, l.amountIn, l.minAmountOut, l.amountOut,
        l.quotedAmountOut, int(l.gasUsed), l.effectiveGasPriceWei, l.l1FeeWei, l.blockNumber, l.revertReason,
      ],
    });
  }
  out.push(...inventoryStatements(r, "before", r.inventory.before, at));
  if (r.inventory.after) out.push(...inventoryStatements(r, "after", r.inventory.after, at));
  // the record carries the reference price of the market it acted on (the market views carry all)
  if (r.market?.oracle && r.ticker) {
    const s = referenceStatement(r.ticker, r.market.oracle, at);
    if (s) out.push(s);
  }
  return out;
}

/** Statements for the per-stock live views of a cycle. */
export function marketViewStatements(cycleId: string, views: MarketViewJson[]): InStatement[] {
  const out: InStatement[] = [];
  for (const v of views) {
    const at = ms(v.takenAt);
    out.push({
      sql: `INSERT INTO market_latest (ticker, updated_at, cycle_id, view) VALUES (?, ?, ?, ?)
            ON CONFLICT (ticker) DO UPDATE SET updated_at = excluded.updated_at, cycle_id = excluded.cycle_id, view = excluded.view
            WHERE excluded.updated_at >= market_latest.updated_at`,
      args: [v.ticker, at, cycleId, JSON.stringify(v)],
    });
    if (v.reference) {
      const s = referenceStatement(v.ticker, v.reference, at);
      if (s) out.push(s);
    }
  }
  return out;
}

/** Records one bot cycle atomically: the cycle, per-stock results, legs, inventory, prices, live views. */
export async function recordCycle(db: Db, record: CycleRecordJson, views: MarketViewJson[] = []): Promise<void> {
  await db.batch([...cycleStatements(record), ...marketViewStatements(record.cycleId, views)], "write");
}

/** started_at (ms) of the newest cycle in the database, or null when it has none. */
export async function latestCycleStartedAt(db: Db): Promise<number | null> {
  const rs = await db.execute("SELECT MAX(started_at) AS t FROM cycles");
  const t = rs.rows[0]?.t;
  return t === null || t === undefined ? null : Number(t);
}

export interface ImportResult {
  /** schemaVersion 3 records read (cycles already in the database are left unchanged) */
  imported: number;
  skippedOtherSchema: number;
  invalid: number;
}

/**
 * Imports cycles.jsonl content (idempotent: cycles already present are left as they are).
 * Only schemaVersion 3 records (mUSDT + US stocks) are imported; older ones used other quote
 * tokens and decimals and would mix units in the metrics.
 */
export async function importCycleLines(
  db: Db,
  input: string | Iterable<string> | AsyncIterable<string>,
  schemaVersion = 3,
  opts: { sinceMs?: number } = {},
): Promise<ImportResult> {
  const result: ImportResult = { imported: 0, skippedOtherSchema: 0, invalid: 0 };
  let batch: InStatement[] = [];
  const flush = async () => {
    if (batch.length > 0) await db.batch(batch, "write");
    batch = [];
  };
  // a string is split here; a large cycles.jsonl should be passed as a line stream instead (memory)
  const lines = typeof input === "string" ? input.split(/\r?\n/) : input;
  for await (const line of lines) {
    if (!line.trim()) continue;
    let r: CycleRecordJson;
    try {
      r = JSON.parse(line) as CycleRecordJson;
    } catch {
      result.invalid++;
      continue;
    }
    if (r.schemaVersion !== schemaVersion) {
      result.skippedOtherSchema++;
      continue;
    }
    // already in the database (it holds everything up to its latest cycle): no statements needed
    if (opts.sinceMs !== undefined && Date.parse(r.startedAt) < opts.sinceMs) continue;
    try {
      batch.push(...cycleStatements(r));
      result.imported++;
    } catch {
      result.invalid++;
    }
    if (batch.length >= 500) await flush();
  }
  await flush();
  return result;
}
