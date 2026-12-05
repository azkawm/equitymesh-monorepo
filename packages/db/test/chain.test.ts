import { createClient } from "@libsql/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getCursor,
  indexerStatus,
  latestOraclePrices,
  listSwaps,
  migrate,
  MIGRATIONS,
  openDb,
  oraclePriceHistory,
  poolPricePoints,
  recordChunk,
  schemaVersion,
  SCHEMA_VERSION,
  type Db,
  type SwapRow,
} from "../src";

const T0 = Date.parse("2026-12-04T15:00:00.000Z");
const POOL = "0x" + "ab".repeat(32);

function swap(i: number, over: Partial<SwapRow> = {}): SwapRow {
  return {
    chainId: 84532,
    txHash: "0x" + i.toString(16).padStart(64, "0"),
    logIndex: 3,
    blockNumber: 1000 + i,
    blockTime: T0 + i * 60_000,
    poolId: POOL,
    ticker: "NVDA",
    sender: "0xrouter",
    executorTag: "0x" + "0".repeat(64),
    amount0: "-1000000000",
    amount1: "5500000000000000000",
    sqrtPriceX96: "1062957342685774261776611",
    tick: -224392,
    priceE8: String(180_00000000 + i * 1_00000000),
    trader: "0xbot",
    traderLabel: "bot",
    side: "BUY",
    quoteAmount: "1000000000",
    stockAmount: "5500000000000000000",
    ...over,
  };
}

let db: Db;
beforeEach(async () => {
  db = await openDb({ url: ":memory:" });
});
afterEach(() => db.close());

describe("schema upgrade", () => {
  it("upgrades a version 1 database (bot tables only) to the current version, keeping its data", async () => {
    const old = createClient({ url: ":memory:" });
    await old.batch([...MIGRATIONS[0]!, `INSERT INTO meta (key, value) VALUES ('schema_version', '1')`], "write");
    await old.execute(`INSERT INTO reference_prices VALUES ('NVDA', 1, 18000000000, 'api', NULL, 1)`);
    await migrate(old);
    expect(await schemaVersion(old)).toBe(SCHEMA_VERSION);
    expect((await old.execute(`SELECT COUNT(*) AS n FROM reference_prices`)).rows[0]!.n).toBe(1);
    expect((await old.execute(`SELECT COUNT(*) AS n FROM pool_swaps`)).rows[0]!.n).toBe(0);
    old.close();
  });
});

describe("indexer chunks", () => {
  it("writes events and moves the cursor in one step; re-reading a range changes nothing", async () => {
    expect(await getCursor(db, 84532, "core")).toBeNull();
    const rows = { swaps: [swap(1), swap(2)] };
    await recordChunk(db, { chainId: 84532, stream: "core", toBlock: 1999, headBlock: 2500 }, rows);
    await recordChunk(db, { chainId: 84532, stream: "core", toBlock: 1999, headBlock: 2500 }, rows);
    expect(await getCursor(db, 84532, "core")).toBe(2000);
    expect((await listSwaps(db)).items).toHaveLength(2);
    const [s] = await indexerStatus(db);
    expect(s).toMatchObject({ chainId: 84532, stream: "core", nextBlock: 2000, headBlock: 2500, lagBlocks: 501 });
  });

  it("lists swaps newest first with filters and paging", async () => {
    await recordChunk(db, { chainId: 84532, stream: "core", toBlock: 2000, headBlock: 2000 }, {
      swaps: [swap(1), swap(2, { traderLabel: "noise", trader: "0xnoise", side: "SELL" }), swap(3, { chainId: 1301, ticker: "AAPL" })],
    });
    expect((await listSwaps(db)).items.map((s) => s.blockNumber)).toEqual([1003, 1002, 1001]);
    expect((await listSwaps(db, { trader: "noise" })).items.map((s) => s.side)).toEqual(["SELL"]);
    expect((await listSwaps(db, { ticker: "AAPL" })).items.map((s) => s.chainId)).toEqual([1301]);
    const p1 = await listSwaps(db, { limit: 2 });
    expect(p1.nextBefore).not.toBeNull();
    expect((await listSwaps(db, { before: p1.nextBefore!, limit: 2 })).items.map((s) => s.blockNumber)).toEqual([1001]);
  });

  it("returns pool price points with the init price and the last price before the window", async () => {
    await recordChunk(db, { chainId: 84532, stream: "init:NVDA", toBlock: 999, headBlock: 2000 }, {
      inits: [{ chainId: 84532, txHash: "0xinit", logIndex: 1, blockNumber: 999, blockTime: T0 - 3_600_000, poolId: POOL, ticker: "NVDA", sqrtPriceX96: "1", tick: 0, priceE8: "17999999999" }],
    });
    await recordChunk(db, { chainId: 84532, stream: "core", toBlock: 2000, headBlock: 2000 }, { swaps: [swap(1), swap(2), swap(3)] });

    const all = await poolPricePoints(db, { ticker: "NVDA" });
    expect(all.points.map((p) => [p.kind, p.priceE8])).toEqual([
      ["init", 17_999_999_999n],
      ["swap", 181_00000000n],
      ["swap", 182_00000000n],
      ["swap", 183_00000000n],
    ]);
    const window = await poolPricePoints(db, { ticker: "NVDA", from: T0 + 2 * 60_000 });
    expect(window.points.map((p) => p.priceE8)).toEqual([182_00000000n, 183_00000000n]);
    expect(window.before.map((p) => p.priceE8)).toEqual([181_00000000n]);
  });

  it("stores oracle updates per kind", async () => {
    await recordChunk(db, { chainId: 84532, stream: "core", toBlock: 2000, headBlock: 2000 }, {
      oracle: [
        { chainId: 84532, txHash: "0x1", logIndex: 0, blockNumber: 1, blockTime: T0, oracle: "0xo", kind: "mock-stock", ticker: "NVDA", priceE8: "18000000000", observedAtSec: null, marketOpen: null },
        { chainId: 84532, txHash: "0x2", logIndex: 0, blockNumber: 2, blockTime: T0 + 1, oracle: "0xf", kind: "feed", ticker: "NVDA", priceE8: "18050000000", observedAtSec: T0 / 1000, marketOpen: false },
      ],
    });
    const all = await oraclePriceHistory(db, { ticker: "NVDA" });
    expect(all.map((o) => o.kind)).toEqual(["mock-stock", "feed"]);
    expect(all[1]).toMatchObject({ marketOpen: false, observedAt: new Date(T0).toISOString() });
    expect((await oraclePriceHistory(db, { ticker: "NVDA", kind: "feed" })).map((o) => o.priceE8)).toEqual(["18050000000"]);
  });

  it("returns the newest update per oracle, including one that stopped updating", async () => {
    const feed = (chainId: number, i: number, blockTime: number, ticker = "NVDA") => ({
      chainId, txHash: `0x${chainId}${i}`, logIndex: 0, blockNumber: i, blockTime, oracle: "0xf", kind: "feed" as const,
      ticker, priceE8: String(18_000_000_000 + i), observedAtSec: null, marketOpen: true,
    });
    await recordChunk(db, { chainId: 84532, stream: "core", toBlock: 10, headBlock: 10 }, {
      oracle: [feed(84532, 1, T0), feed(84532, 2, T0 + 600_000), feed(84532, 3, T0 + 600_000, "AAPL")],
    });
    // Sepolia pushed once, long before the others: it must still be listed
    await recordChunk(db, { chainId: 11155111, stream: "core", toBlock: 10, headBlock: 10 }, { oracle: [feed(11155111, 1, T0 - 86_400_000)] });
    const latest = await latestOraclePrices(db, { kind: "feed" });
    expect(latest.map((o) => [o.chainId, o.ticker, o.priceE8])).toEqual([
      [84532, "AAPL", "18000000003"],
      [84532, "NVDA", "18000000002"],
      [11155111, "NVDA", "18000000001"],
    ]);
    expect(await latestOraclePrices(db, { kind: "mock-eth" })).toEqual([]);
  });
});
