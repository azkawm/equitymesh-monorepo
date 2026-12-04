/* eslint-disable @typescript-eslint/no-explicit-any -- assertions on loose API JSON responses */
import { openDb, recordChunk, type PricePoint, type SwapRow } from "@equitymesh/db";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { GET as indexer } from "../app/api/indexer/route";
import { GET as gap } from "../app/api/prices/gap/route";
import { GET as oracle } from "../app/api/prices/oracle/route";
import { GET as pools } from "../app/api/prices/pools/route";
import { GET as swaps } from "../app/api/swaps/route";
import { resetDbForTests } from "../lib/server/db";
import { autoInterval, candles, gapSeries } from "../lib/server/series";

const H = 3_600_000;
const T0 = Date.parse("2026-12-04T15:00:00.000Z");
const POOL = "0x" + "ab".repeat(32);

const get = (url: string) => new Request(`http://localhost${url}`);
const body = async (r: Response) => ({ status: r.status, json: (await r.json()) as Record<string, any> });

const pt = (chainId: number, t: number, usd: number, kind: "init" | "swap" = "swap"): PricePoint => ({
  chainId,
  t,
  priceE8: BigInt(Math.round(usd * 1e8)),
  kind,
  traderLabel: kind === "swap" ? "bot" : null,
});

function swap(chainId: number, n: number, t: number, usd: number, over: Partial<SwapRow> = {}): SwapRow {
  return {
    chainId,
    txHash: "0x" + (chainId * 1000 + n).toString(16).padStart(64, "0"),
    logIndex: 1,
    blockNumber: 100 + n,
    blockTime: t,
    poolId: POOL,
    ticker: "NVDA",
    sender: "0xrouter",
    executorTag: "0x" + "0".repeat(64),
    amount0: "1",
    amount1: "-1",
    sqrtPriceX96: "1",
    tick: 0,
    priceE8: String(Math.round(usd * 1e8)),
    trader: "0xbot",
    traderLabel: "bot",
    side: "BUY",
    quoteAmount: "1000000000",
    stockAmount: "5500000000000000000",
    ...over,
  };
}

describe("series", () => {
  it("builds OHLC candles per chain, carrying the price through quiet buckets", () => {
    const points = [pt(84532, T0 + 10_000, 181), pt(84532, T0 + 20_000, 183), pt(84532, T0 + 30_000, 182)];
    const [c] = candles(points, [pt(84532, T0 - H, 180, "init")], T0, T0 + 3 * 60_000 - 1, 60_000);
    expect(c!.candles.map((x) => [x.open, x.high, x.low, x.close, x.swaps])).toEqual([
      ["18000000000", "18300000000", "18000000000", "18200000000", 3],
      ["18200000000", "18200000000", "18200000000", "18200000000", 0],
      ["18200000000", "18200000000", "18200000000", "18200000000", 0],
    ]);
  });

  it("starts a chain's candles at its first price when nothing came before", () => {
    const [c] = candles([pt(1301, T0 + 90_000, 179, "init")], [], T0, T0 + 3 * 60_000 - 1, 60_000);
    expect(c!.candles.map((x) => x.t)).toEqual([new Date(T0 + 60_000).toISOString(), new Date(T0 + 120_000).toISOString()]);
  });

  it("samples the cross-chain gap at each bucket end", () => {
    const before = [pt(84532, T0 - H, 180, "init"), pt(1301, T0 - H, 180, "init")];
    const points = [pt(1301, T0 + 10_000, 181.8), pt(11155111, T0 + 70_000, 180.9)];
    const g = gapSeries(points, before, T0, T0 + 2 * 60_000 - 1, 60_000);
    expect(g.map((s) => [s.gapBps, s.cheapestChainId, s.richestChainId])).toEqual([
      [100, 84532, 1301],
      [100, 84532, 1301],
    ]);
    expect(g[1]!.prices).toEqual({ "1301": "18180000000", "84532": "18000000000", "11155111": "18090000000" });
  });

  it("picks an interval with at most ~300 buckets", () => {
    expect(autoInterval(H)).toBe("1m");
    expect(autoInterval(24 * H)).toBe("5m");
    expect(autoInterval(7 * 24 * H)).toBe("1h");
  });
});

describe("indexer API", () => {
  beforeAll(async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "em-web-chain-"));
    process.env.DATABASE_URL = pathToFileURL(path.join(dir, "web.db")).href;
    resetDbForTests();
    const db = await openDb({ url: process.env.DATABASE_URL });
    const now = Date.now();
    const init = (chainId: number, usd: number) => ({
      chainId, txHash: `0xinit${chainId}`, logIndex: 0, blockNumber: 1, blockTime: now - 2 * H, poolId: POOL, ticker: "NVDA",
      sqrtPriceX96: "1", tick: 0, priceE8: String(usd * 1e8),
    });
    await recordChunk(db, { chainId: 84532, stream: "logs@1", toBlock: 500, headBlock: 500 }, {
      inits: [init(84532, 180)],
      swaps: [swap(84532, 1, now - H, 181), swap(84532, 2, now - H / 2, 180.5, { traderLabel: "noise", trader: "0xnoise", side: "SELL" })],
      oracle: [{ chainId: 84532, txHash: "0xo", logIndex: 0, blockNumber: 1, blockTime: now - 2 * H, oracle: "0xo", kind: "mock-stock", ticker: "NVDA", priceE8: "18000000000", observedAtSec: null, marketOpen: null }],
    }, now);
    await recordChunk(db, { chainId: 1301, stream: "logs@1", toBlock: 700, headBlock: 720 }, { inits: [init(1301, 182)] }, now);
    db.close();
  });

  it("lists swaps with explorer links and filters", async () => {
    const all = await body(await swaps(get("/api/swaps")));
    expect(all.json.items.map((s: any) => s.traderLabel)).toEqual(["noise", "bot"]);
    expect(all.json.items[0].explorerUrl).toMatch(/^https:\/\/sepolia\.basescan\.org\/tx\/0x/);
    expect((await body(await swaps(get("/api/swaps?trader=bot")))).json.items).toHaveLength(1);
    expect((await body(await swaps(get("/api/swaps?trader=whale")))).status).toBe(400);
  });

  it("serves pool candles and the gap series", async () => {
    const p = await body(await pools(get("/api/prices/pools?ticker=NVDA&window=24h&interval=1h")));
    expect(p.status).toBe(200);
    expect(p.json.chains.map((c: any) => c.name)).toEqual(["Unichain Sepolia", "Base Sepolia"]);
    const base = p.json.chains[1].candles;
    expect(base.at(-1).close).toBe("18050000000");
    expect(base.reduce((n: number, c: any) => n + c.swaps, 0)).toBe(2);

    const g = await body(await gap(get("/api/prices/gap?ticker=NVDA&window=24h&interval=1h")));
    // last sample: Base 180.50 vs Unichain 182.00 -> 83 bps
    expect(g.json.items.at(-1)).toMatchObject({ gapBps: 83, cheapestChainId: 84532, richestChainId: 1301 });

    expect((await body(await pools(get("/api/prices/pools?ticker=NVDA&window=30d&interval=1m")))).status).toBe(400);
    expect((await body(await pools(get("/api/prices/pools?ticker=NVDA&window=all")))).json.interval).toBe("1m");
  });

  it("serves oracle history and indexer status", async () => {
    const o = await body(await oracle(get("/api/prices/oracle?ticker=NVDA")));
    expect(o.json.items.map((x: any) => [x.kind, x.priceE8])).toEqual([["mock-stock", "18000000000"]]);
    const s = await body(await indexer(get("/api/indexer")));
    expect(s.json.ok).toBe(true);
    expect(s.json.chains.find((c: any) => c.chainId === 1301)).toMatchObject({ indexedBlock: 700, lagBlocks: 20, alive: true });
  });
});
