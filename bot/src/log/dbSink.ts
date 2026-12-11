import {
  getMetrics,
  importCycleLines,
  latestCycleStartedAt,
  listTrades,
  openDb,
  readControl,
  recordApplied,
  recordCycle,
  resolveControl,
  type ControlScope,
  type CycleRecordJson,
  type Db,
  type EffectiveControl,
  type MarketViewJson,
} from "@equitymesh/db";
import { createReadStream, existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import type { Env } from "../config/env";
import type { MarketSnapshot } from "../monitor/types";
import type { CycleRecord } from "./cycleRecord";

/**
 * Writes each cycle to the shared SQLite database (packages/db) next to cycles.jsonl.
 * cycles.jsonl stays the source of truth: on startup the database imports any records it is
 * missing, and a database error only prints a warning; it never stops or delays trading.
 */
export interface DbSink {
  /** Where it writes, for the banner. */
  label: string;
  record(record: CycleRecord, snapshots: MarketSnapshot[]): Promise<void>;
  /**
   * Operator / AI control for the next cycle: reads the settings, resolves them against what the bot
   * trades and records what is applied (for the API). Any error means "no control": the bot's defaults.
   */
  control(scope: ControlScope, defaultMinNetProfit: string): Promise<EffectiveControl | null>;
  /** For the status the bot publishes in ENS: realized net and trades of the last 24 h, and its latest live trade. */
  recentStats(now?: number): Promise<{ realizedNet24h: string; trades24h: number; lastTrade: { at: string; ticker: string; buyChainId: number; sellChainId: number; net: string | null } | null } | null>;
  close(): void;
}

/** Live view of one stock for the dashboard (market_latest), from the bot's snapshot. */
export function toMarketView(s: MarketSnapshot): MarketViewJson {
  return {
    ticker: s.ticker,
    stockSymbol: s.stockSymbol,
    takenAt: s.takenAt.toISOString(),
    gapBps: s.gapBps,
    cheapestChainId: s.cheapestChainId,
    richestChainId: s.richestChainId,
    priceError: s.priceError,
    reference: s.oracle
      ? {
          stockPriceE8: s.oracle.stockPriceE8.toString(),
          ethPriceE8: s.oracle.ethPriceE8.toString(),
          updatedAt: new Date(Number(s.oracle.updatedAt) * 1000).toISOString(),
          ageSec: s.oracle.ageSec,
          source: s.oracle.source,
          provider: s.oracle.provider ?? null,
        }
      : null,
    venues: s.venues.map((v) => ({
      chainId: v.chainId,
      name: v.name,
      blockNumber: Number(v.blockNumber),
      poolId: v.poolId,
      midPriceE8: v.midPriceE8.toString(),
      deviationBps: v.deviationBps,
      paused: v.hook.paused,
      lpFee: v.lpFee,
      liquidity: v.liquidity.toString(),
      maxQuotePerSwap: v.hook.maxQuotePerSwap.toString(),
      maxStockPerSwap: v.hook.maxStockPerSwap.toString(),
      gasPriceWei: v.gas.gasPriceWei.toString(),
      bot: { quote: v.bot.quote.toString(), stock: v.bot.stock.toString(), eth: v.bot.eth.toString() },
    })),
    errors: s.errors.map((e) => ({ ...e })),
  };
}

/** On startup, cycles from this long before the database's newest one are imported again (idempotent). */
const IMPORT_OVERLAP_MS = 60 * 60 * 1000;

const describeUrl =(url: string | undefined) => (url === undefined ? "data/equitymesh.db" : url.replace(/\/\/[^@/]*@/, "//***@"));

/**
 * Opens the database and imports cycles.jsonl records it does not have yet.
 * Returns null (and prints why) when disabled or when the database cannot be opened.
 */
export async function openDbSink(env: Env, logFile: string, warn: (msg: string) => void = console.warn): Promise<DbSink | null> {
  if (!env.DB_ENABLED) return null;
  let db: Db;
  try {
    db = await openDb({ url: env.DATABASE_URL, authToken: env.DATABASE_AUTH_TOKEN });
  } catch (err) {
    warn(`  db: not available (${(err as Error).message}); continuing with cycles.jsonl only`);
    return null;
  }
  let label = describeUrl(env.DATABASE_URL);
  if (existsSync(logFile)) {
    try {
      // streamed line by line: cycles.jsonl grows without bound and once outgrew the container's memory
      const latest = await latestCycleStartedAt(db);
      const lines = createInterface({ input: createReadStream(logFile, "utf8"), crlfDelay: Infinity });
      const r = await importCycleLines(db, lines, 3, { sinceMs: latest === null ? undefined : latest - IMPORT_OVERLAP_MS });
      label += ` (synced ${r.imported} cycles from cycles.jsonl${r.skippedOtherSchema ? `, ${r.skippedOtherSchema} older-format skipped` : ""})`;
    } catch (err) {
      warn(`  db: importing cycles.jsonl failed (${(err as Error).message}); new cycles are still written`);
    }
  }

  let failures = 0;
  let controlWarned = false;
  return {
    label,
    async control(scope, defaultMinNetProfit) {
      try {
        const effective = resolveControl(await readControl(db), scope, defaultMinNetProfit);
        await recordApplied(db, { effective, scope, defaultMinNetProfit });
        controlWarned = false;
        return effective;
      } catch (err) {
        if (!controlWarned) warn(`  control: settings not readable (${(err as Error).message}); using the bot's defaults`);
        controlWarned = true;
        return null;
      }
    },
    async record(record, snapshots) {
      try {
        await recordCycle(db, record as unknown as CycleRecordJson, snapshots.map(toMarketView));
        if (failures > 0) warn(`  db: writing again after ${failures} failed cycle(s); restart the bot to backfill them`);
        failures = 0;
      } catch (err) {
        failures++;
        // first failure and then every 20th, so a broken database does not flood the console
        if (failures === 1 || failures % 20 === 0) warn(`  db: cycle not written (${(err as Error).message}); cycles.jsonl has it`);
      }
    },
    async recentStats(now = Date.now()) {
      try {
        const [m, t] = await Promise.all([getMetrics(db, { since: now - 86_400_000, mode: "LIVE" }), listTrades(db, { mode: "LIVE", limit: 1 })]);
        const usd = (raw: string) => (Number(BigInt(raw) / 10_000n) / 100).toFixed(2); // mUSDT, truncated to cents
        const last = t.items.find((x) => x.outcome === "EXECUTED" && x.ticker !== null && x.buyChainId !== null && x.sellChainId !== null);
        return {
          realizedNet24h: usd(m.pnl.actualNet),
          trades24h: m.pnl.trades,
          lastTrade: last ? { at: last.startedAt, ticker: last.ticker!, buyChainId: last.buyChainId!, sellChainId: last.sellChainId!, net: last.actualNet === null ? null : usd(last.actualNet) } : null,
        };
      } catch {
        return null;
      }
    },
    close: () => db.close(),
  };
}
