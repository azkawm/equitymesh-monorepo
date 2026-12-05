/* eslint-disable @typescript-eslint/no-explicit-any -- assertions on loose API JSON responses */
import { importCycleLines, openDb, recordChunk } from "@equitymesh/db";
import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { GET as cycle } from "../app/api/cycles/[id]/route";
import { GET as cycles } from "../app/api/cycles/route";
import { GET as health } from "../app/api/health/route";
import { GET as metrics } from "../app/api/metrics/route";
import { GET as oracleLatest } from "../app/api/prices/oracle/latest/route";
import { GET as trades } from "../app/api/trades/route";
import { resetDbForTests } from "../lib/server/db";
import { windowStart } from "../lib/server/http";
import { valueInventory } from "../lib/server/value";

/** Seeded with the three real fork-rehearsal cycles (packages/db/test/data). */
const here = path.dirname(fileURLToPath(import.meta.url));
const REHEARSAL = readFileSync(path.join(here, "../../packages/db/test/data/fork-rehearsal.jsonl"), "utf8");
const AAPL_TRADE = "be2e3142-6273-483f-95ed-e747e33fd9e9";

const get = (url: string) => new Request(`http://localhost${url}`);
const body = async (r: Response) => ({ status: r.status, json: (await r.json()) as Record<string, any> });

beforeAll(async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "em-web-"));
  process.env.DATABASE_URL = pathToFileURL(path.join(dir, "web.db")).href;
  resetDbForTests();
  const db = await openDb({ url: process.env.DATABASE_URL });
  await importCycleLines(db, REHEARSAL);
  // two feed oracles: Base Sepolia pushed 5 min ago, Sepolia stopped 3 h ago
  const push = (chainId: number, agoMs: number) => ({
    chainId, txHash: `0x${chainId}`, logIndex: 0, blockNumber: 1, blockTime: Date.now() - agoMs, oracle: "0xf", kind: "feed" as const,
    ticker: "NVDA", priceE8: "18000000000", observedAtSec: null, marketOpen: true,
  });
  for (const [chainId, agoMs] of [[84532, 300_000], [11155111, 10_800_000]]) {
    await recordChunk(db, { chainId, stream: "core", toBlock: 1, headBlock: 1 }, { oracle: [push(chainId, agoMs)] });
  }
  db.close();
});

describe("read-only API", () => {
  it("lists cycles newest first and validates query parameters", async () => {
    const r = await body(await cycles(get("/api/cycles?limit=2")));
    expect(r.status).toBe(200);
    expect(r.json.items).toHaveLength(2);
    expect(r.json.nextBefore).not.toBeNull();
    expect((await body(await cycles(get("/api/cycles?ticker=nvda")))).status).toBe(400);
    expect((await body(await cycles(get("/api/cycles?limit=9999")))).status).toBe(400);
    expect((await body(await cycles(get("/api/cycles?outcome=WHATEVER")))).status).toBe(400);
  });

  it("filters by every outcome the bot logs, incl. REJECTED / STALE / WAIT", async () => {
    for (const outcome of ["REJECTED", "STALE", "WAIT"]) {
      const r = await body(await cycles(get(`/api/cycles?outcome=${outcome}`)));
      expect(r.status).toBe(200);
      expect(r.json.items.every((c: any) => c.outcome === outcome)).toBe(true);
    }
  });

  it("returns one full cycle record, 404 for an unknown id, 400 for a malformed one", async () => {
    const ok = await body(await cycle(get(`/api/cycles/${AAPL_TRADE}`), { params: Promise.resolve({ id: AAPL_TRADE }) }));
    expect(ok.status).toBe(200);
    expect(ok.json.ticker).toBe("AAPL");
    expect(ok.json.schemaVersion).toBe(3);
    expect((await cycle(get("/api/cycles/nope"), { params: Promise.resolve({ id: "nope" }) })).status).toBe(404);
    expect((await cycle(get("/api/cycles/x"), { params: Promise.resolve({ id: "../etc" }) })).status).toBe(400);
  });

  it("lists trades with legs and block-explorer links", async () => {
    const r = await body(await trades(get("/api/trades?mode=LIVE")));
    expect(r.json.items.map((t: any) => t.ticker)).toEqual(["NVDA", "AAPL"]);
    const buy = r.json.items[1].legs.find((l: any) => l.side === "BUY");
    expect(buy.chainName).toBe("Unichain Sepolia");
    expect(buy.explorerUrl).toBe(`https://sepolia.uniscan.xyz/tx/${buy.txHash}`);
  });

  it("computes metrics for a window", async () => {
    const all = await body(await metrics(get("/api/metrics?window=all")));
    expect(all.json).toMatchObject({ window: "all", cycles: 3, pnl: { trades: 2, actualNet: "42616220" } });
    const recent = await body(await metrics(get("/api/metrics?window=1h")));
    expect(recent.json.cycles).toBe(0); // the rehearsal is older than an hour
    expect((await metrics(get("/api/metrics?window=2y"))).status).toBe(400);
  });

  it("lists the newest oracle update per chain and flags the stale one", async () => {
    const r = await body(await oracleLatest(get("/api/prices/oracle/latest")));
    expect(r.json.staleAfterSec).toBe(3600);
    expect(r.json.items.map((o: any) => [o.chainName, o.stale])).toEqual([
      ["Base Sepolia", false],
      ["Sepolia", true],
    ]);
    expect((await oracleLatest(get("/api/prices/oracle/latest?kind=bogus"))).status).toBe(400);
  });

  it("reports the bot as not alive when its last cycle is old", async () => {
    const r = await body(await health(get("/api/health")));
    expect(r.json.bot).toMatchObject({ alive: false, breakerOpen: false });
    expect(Date.parse(r.json.bot.lastCycleAt)).toBeLessThan(Date.now());
  });
});

describe("helpers", () => {
  it("turns a window into a start time", () => {
    expect(windowStart("24h", 1_000_000_000_000)).toBe(1_000_000_000_000 - 86_400_000);
    expect(windowStart("all")).toBeUndefined();
  });

  it("values inventory with integer math", () => {
    const v = valueInventory(
      { cycleId: "c", at: "2026-12-04T00:00:00.000Z", phase: "before", chains: [{ chainId: 84532, quote: "1000000", ethWei: "10000000000000000", stocks: { NVDA: "2000000000000000000" } }] },
      [
        {
          ticker: "NVDA",
          updatedAt: "",
          cycleId: "c",
          view: { reference: { stockPriceE8: "18000000000", ethPriceE8: "300000000000" } } as any,
        },
      ],
    );
    // 1 mUSDT + 2 NVDA x 180 + 0.01 ETH x 3000 = 1 + 360 + 30 = 391 USD
    expect(v.total).toBe("391000000");
    expect(v.chains[0]!.stocks[0]!.value).toBe("360000000");
    expect(v.chains[0]!.ethValue).toBe("30000000");
  });
});
