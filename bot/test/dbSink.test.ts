import { latestMarkets, listCycles, openDb, referencePrices } from "@equitymesh/db";
import { copyFileSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { parseEnv } from "../src/config/env";
import type { CycleResult } from "../src/cycle";
import { toCycleRecord } from "../src/log/cycleRecord";
import { openDbSink, toMarketView } from "../src/log/dbSink";
import { ASSETS, market, venue } from "./fixtures";

const here = path.dirname(fileURLToPath(import.meta.url));
/** anvil account #0, a well-known public test key (never funded on a real network) */
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const env = (extra: Record<string, string>) => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, ...extra });
/** Three real schemaVersion 3 records from the fork rehearsal (shared with packages/db tests). */
const REHEARSAL = path.join(here, "../../packages/db/test/data/fork-rehearsal.jsonl");

function tempDbUrl(): { url: string; dir: string } {
  const dir = mkdtempSync(path.join(os.tmpdir(), "em-db-"));
  return { url: pathToFileURL(path.join(dir, "test.db")).href, dir };
}

function cycle(): CycleResult {
  const t = new Date("2026-12-04T15:00:00.000Z");
  const nvda = market([venue(84532, 180_00000000n), venue(1301, 181_00000000n)], "NVDA");
  const aapl = market([venue(84532, 240_00000000n), venue(1301, 240_00000000n)], "AAPL");
  return {
    startedAt: t,
    finishedAt: new Date(t.getTime() + 900),
    mode: "DRY_RUN",
    strategyId: "baseline-v1",
    outcome: "NO_ACTION",
    reasonCode: "NO_OPPORTUNITY",
    session: { state: "OPEN", reason: "REGULAR_HOURS", nyDate: "2026-12-04", nyTime: "10:00" },
    ticker: null,
    snapshot: null,
    snapshots: [nvda, aapl],
    evaluations: [],
    proposal: null,
    verdict: null,
    execution: null,
    postSnapshot: null,
    timings: { monitorMs: 300, strategyMs: 20, riskMs: null, executionMs: null },
    errors: [],
  };
}

describe("database sink", () => {
  it("imports cycles.jsonl on startup, then writes each cycle with a live view per stock", async () => {
    const { url, dir } = tempDbUrl();
    const log = path.join(dir, "cycles.jsonl");
    copyFileSync(REHEARSAL, log);

    const sink = await openDbSink(env({ DATABASE_URL: url }), log);
    expect(sink?.label).toMatch(/synced 3 cycles/);

    const r = cycle();
    await sink!.record(toCycleRecord(r, "live-1", { open: false, reason: null }, ASSETS), r.snapshots);
    sink!.close();

    const db = await openDb({ url });
    expect((await listCycles(db)).items.map((c) => c.cycleId)[0]).toBe("live-1");
    const views = await latestMarkets(db);
    expect(views.map((v) => v.ticker)).toEqual(["AAPL", "NVDA"]);
    expect(views.find((v) => v.ticker === "NVDA")!.view.venues.map((v) => v.midPriceE8)).toEqual(["18000000000", "18100000000"]);
    expect((await referencePrices(db, { ticker: "AAPL" })).length).toBeGreaterThan(0);
    db.close();
  });

  it("is off with DB_ENABLED=false", async () => {
    expect(await openDbSink(env({ DB_ENABLED: "false" }), "nope.jsonl")).toBeNull();
  });

  it("a database that cannot be opened is a warning, not a crash", async () => {
    const warnings: string[] = [];
    const sink = await openDbSink(env({ DATABASE_URL: "file:///this/does/not/exist/\u0000/x.db" }), "nope.jsonl", (m) => warnings.push(m));
    expect(sink).toBeNull();
    expect(warnings[0]).toMatch(/db: not available/);
  });

  it("maps a snapshot to the dashboard view (amounts as strings)", () => {
    const v = toMarketView(market([venue(84532, 180_00000000n)], "ZM"));
    expect(v).toMatchObject({ ticker: "ZM", stockSymbol: "mZM", venues: [{ chainId: 84532, midPriceE8: "18000000000", paused: false }] });
    expect(typeof v.venues[0]!.bot.stock).toBe("string");
  });
});
