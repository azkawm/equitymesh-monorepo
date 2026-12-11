import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  botStatus,
  cyclesAfter,
  getCycle,
  getMetrics,
  importCycleLines,
  latestCycleStartedAt,
  latestInventory,
  latestMarkets,
  listCycles,
  listTrades,
  migrate,
  openDb,
  recordCycle,
  referencePrices,
  schemaVersion,
  SCHEMA_VERSION,
  type CycleRecordJson,
  type Db,
  type MarketViewJson,
} from "../src";

/**
 * Real cycles.jsonl lines from the 2026-12-04 rehearsal on three anvil forks (schemaVersion 3):
 *   0 DRY_RUN  SIMULATED NVDA  (est. net 9.26 mUSDT)
 *   1 LIVE     EXECUTED  AAPL  (AAPL -3% on Unichain; actual net 33.289738 mUSDT)
 *   2 LIVE     EXECUTED  NVDA  (AAPL price API 404 -> PRICE_SOURCE_ERROR; actual net 9.326482 mUSDT)
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const TEXT = readFileSync(path.join(here, "data/fork-rehearsal.jsonl"), "utf8");
const RECORDS = TEXT.trim().split(/\r?\n/).map((l) => JSON.parse(l) as CycleRecordJson);
const [DRY, AAPL_TRADE, NVDA_TRADE] = RECORDS as [CycleRecordJson, CycleRecordJson, CycleRecordJson];

function view(ticker: string, takenAt: string, priceE8: string, observedAt: string): MarketViewJson {
  return {
    ticker,
    stockSymbol: `m${ticker}`,
    takenAt,
    gapBps: 12,
    cheapestChainId: 84532,
    richestChainId: 1301,
    priceError: null,
    reference: { stockPriceE8: priceE8, ethPriceE8: "300000000000", updatedAt: observedAt, ageSec: 5, source: "api", provider: "simulation" },
    venues: [],
    errors: [],
  };
}

let db: Db;
beforeEach(async () => {
  db = await openDb({ url: ":memory:" });
});
afterEach(() => db.close());

describe("schema", () => {
  it("creates every table once and records the version", async () => {
    expect(await schemaVersion(db)).toBe(SCHEMA_VERSION);
    await migrate(db); // second run is a no-op
    const t = await db.execute(`SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name`);
    expect(t.rows.map((r) => r.name)).toEqual([
      "admin_events", "chain_cursors", "cycles", "inventory", "legs", "liquidity_events", "market_evals", "market_latest", "meta",
      "oracle_prices", "pool_inits", "pool_swaps", "reference_prices",
    ]);
  });

  it("refuses a database written by newer code", async () => {
    await db.execute(`UPDATE meta SET value = '99' WHERE key = 'schema_version'`);
    await expect(migrate(db)).rejects.toThrow(/newer than this code/);
  });
});

describe("recording cycles", () => {
  it("stores the cycle, per-stock results, legs, inventory and reference price", async () => {
    await recordCycle(db, AAPL_TRADE);
    const page = await listCycles(db);
    expect(page.items).toHaveLength(1);
    const c = page.items[0]!;
    expect(c).toMatchObject({ cycleId: AAPL_TRADE.cycleId, mode: "LIVE", outcome: "EXECUTED", ticker: "AAPL", approved: true, proposalAction: "ARBITRAGE" });
    expect(c.actualNet).toBe("33289738");
    expect(c.gapAfterBps).toBe(AAPL_TRADE.execution!.gapAfterBps);
    expect(await getCycle(db, AAPL_TRADE.cycleId)).toEqual(AAPL_TRADE);

    const evals = await db.execute(`SELECT ticker, status, reason_code FROM market_evals ORDER BY ticker`);
    expect(evals.rows.map((r) => [r.ticker, r.status])).toEqual([["AAPL", "APPROVED"], ["NVDA", "APPROVED"]]);

    const trades = await listTrades(db);
    expect(trades.items[0]!.legs.map((l) => [l.side, l.status])).toEqual([["BUY", "CONFIRMED"], ["SELL", "CONFIRMED"]]);
    expect(trades.items[0]!.legs[0]!.txHash).toMatch(/^0x[0-9a-f]{64}$/);

    const inv = await latestInventory(db);
    expect(inv?.phase).toBe("after");
    expect(inv?.chains.map((x) => x.chainId)).toEqual([1301, 84532, 11155111]); // ORDER BY chain_id
    expect(Object.keys(inv!.chains[0]!.stocks).sort()).toEqual(["AAPL", "NVDA"]);

    const prices = await referencePrices(db, { ticker: "AAPL" });
    expect(prices).toHaveLength(1);
    expect(prices[0]!.priceE8).toBe(AAPL_TRADE.market!.oracle!.stockPriceE8);
  });

  it("is idempotent per cycleId (a re-import changes nothing)", async () => {
    await recordCycle(db, NVDA_TRADE);
    await recordCycle(db, NVDA_TRADE);
    expect((await listCycles(db)).items).toHaveLength(1);
    expect((await db.execute(`SELECT COUNT(*) AS n FROM legs`)).rows[0]!.n).toBe(2);
  });

  it("keeps the newest live view per stock and one row per price observation", async () => {
    const t0 = "2026-12-04T15:00:00.000Z";
    const t1 = "2026-12-04T15:00:30.000Z";
    await recordCycle(db, { ...DRY, cycleId: "c-new", startedAt: t1, finishedAt: t1 }, [view("NVDA", t1, "18050000000", "2026-12-04T15:00:00.000Z")]);
    // an older cycle written late must not overwrite the newer view
    await recordCycle(db, { ...DRY, cycleId: "c-old", startedAt: t0, finishedAt: t0 }, [view("NVDA", t0, "18050000000", "2026-12-04T15:00:00.000Z")]);
    const m = await latestMarkets(db);
    expect(m).toHaveLength(1);
    expect(m[0]!.cycleId).toBe("c-new");
    const p = await referencePrices(db, { ticker: "NVDA" });
    expect(p.filter((x) => x.provider === "simulation")).toHaveLength(1); // same observation seen twice
  });
});

describe("importing cycles.jsonl", () => {
  it("imports schemaVersion 3 lines and skips other versions and broken lines", async () => {
    const old = JSON.stringify({ ...DRY, schemaVersion: 2, cycleId: "old-midr" });
    const r = await importCycleLines(db, `${TEXT}\n${old}\n{not json\n\n`);
    expect(r).toEqual({ imported: 3, skippedOtherSchema: 1, invalid: 1 });
    expect((await botStatus(db)).cycleCount).toBe(3);
    await importCycleLines(db, TEXT); // again: still 3
    expect((await botStatus(db)).cycleCount).toBe(3);
  });

  it("takes a line stream and skips cycles older than sinceMs", async () => {
    expect(await latestCycleStartedAt(db)).toBeNull();
    const lines = TEXT.split("\n");
    async function* stream() {
      yield* lines;
    }
    const starts = lines.filter((l) => l.trim()).map((l) => Date.parse((JSON.parse(l) as { startedAt: string }).startedAt));
    const newest = Math.max(...starts);
    const r = await importCycleLines(db, stream(), 3, { sinceMs: newest });
    expect(r.imported).toBe(1); // only the newest
    expect(await latestCycleStartedAt(db)).toBe(newest);
    await importCycleLines(db, stream()); // the rest
    expect((await botStatus(db)).cycleCount).toBe(3);
  });
});

describe("queries", () => {
  beforeEach(async () => {
    await importCycleLines(db, TEXT);
  });

  it("lists newest first, filters, and pages with nextBefore", async () => {
    const all = await listCycles(db);
    expect(all.items.map((c) => c.cycleId)).toEqual([NVDA_TRADE.cycleId, AAPL_TRADE.cycleId, DRY.cycleId]);
    expect((await listCycles(db, { ticker: "AAPL" })).items.map((c) => c.ticker)).toEqual(["AAPL"]);
    expect((await listCycles(db, { mode: "DRY_RUN" })).items).toHaveLength(1);
    const p1 = await listCycles(db, { limit: 2 });
    expect(p1.items).toHaveLength(2);
    const p2 = await listCycles(db, { limit: 2, before: p1.nextBefore! });
    expect(p2.items.map((c) => c.cycleId)).toEqual([DRY.cycleId]);
    expect(p2.nextBefore).toBeNull();
  });

  it("computes the dashboard metrics (BOT_SPEC 2.4)", async () => {
    const m = await getMetrics(db);
    expect(m.cycles).toBe(3);
    expect(m.byOutcome).toEqual({ EXECUTED: 2, SIMULATED: 1 });
    expect(m.opportunities).toBe(3);
    expect(m.approved).toBe(3);
    expect(m.execution).toMatchObject({ attempted: 2, executed: 2, successRate: 1, simulated: 1 });
    expect(m.pnl.trades).toBe(2);
    expect(m.pnl.actualNet).toBe(String(33_289_738 + 9_326_482));
    expect(m.gap.avgAfterBps).not.toBeNull();
    const nvda = m.perStock.find((s) => s.ticker === "NVDA")!;
    const aapl = m.perStock.find((s) => s.ticker === "AAPL")!;
    expect(nvda).toMatchObject({ evaluations: 3, trades: 1, actualNet: "9326482" });
    expect(aapl).toMatchObject({ evaluations: 3, trades: 1, actualNet: "33289738" });
    expect(aapl.opportunities).toBe(1); // NO_GROSS_EDGE, APPROVED, then PRICE_SOURCE_ERROR
  });

  it("filters metrics by stock and time window", async () => {
    expect((await getMetrics(db, { ticker: "AAPL" })).pnl.actualNet).toBe("33289738");
    expect((await getMetrics(db, { since: "2100-01-01T00:00:00Z" })).cycles).toBe(0);
  });

  it("reports status and cycles finished after a time (live stream)", async () => {
    const s = await botStatus(db);
    expect(s.lastCycle?.cycleId).toBe(NVDA_TRADE.cycleId);
    const after = await cyclesAfter(db, Date.parse(DRY.finishedAt));
    expect(after.map((c) => c.cycleId)).toEqual([AAPL_TRADE.cycleId, NVDA_TRADE.cycleId]);
  });
});
