import { appendFileSync, mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CycleResult } from "../src/cycle";
import type { LegResult } from "../src/executor/executor";
import type { Costs } from "../src/math/costs";
import { restartedMidCycleRecord, toCycleRecord } from "../src/log/cycleRecord";
import { appendRecord, readRecentRecords, toRecentCycles } from "../src/log/jsonl";
import type { RiskVerdict } from "../src/risk/riskEngine";
import { ASSETS, market, QUOTE, SCENARIO_1, STOCK, venue } from "./fixtures";

/** Top-level keys from BOT_SPEC.md section 2.2. Every record must have all of them. */
const SPEC_KEYS = [
  "schemaVersion", "cycleId", "assets", "startedAt", "finishedAt", "mode", "strategy", "outcome", "reasonCode", "ticker", "session",
  "timings", "markets", "market", "proposal", "risk", "costs", "execution", "inventory", "shadow", "breaker", "errors",
].sort();

const costs = { quoteIn: 4_000n * QUOTE, stockOut: 22n * STOCK, quoteOut: 4_070n * QUOTE, midEdge: 160n * QUOTE, lpFeeBuy: 12_000_000n, lpFeeSell: 12_210_000n, priceImpact: 65_790_000n, gross: 70n * QUOTE, gasUnitsBuy: 220_000n, gasUnitsSell: 220_000n, gasBuy: 13_200n, gasSell: 13_200n, rebalanceReserve: 4_000_000n, net: 65_973_600n } satisfies Costs;

function base(): CycleResult {
  const t = new Date("2026-12-01T09:00:00.000Z");
  return {
    startedAt: t,
    finishedAt: new Date(t.getTime() + 1000),
    mode: "LIVE",
    strategyId: "baseline-v1",
    outcome: "NO_ACTION",
    reasonCode: "NO_GROSS_EDGE",
    session: { state: "OPEN", reason: "REGULAR_HOURS", nyDate: "2026-12-01", nyTime: "10:00" },
    ticker: null,
    snapshot: market([venue(84532, 180_00000000n), venue(1301, 180_00000000n)]),
    snapshots: [],
    evaluations: [],
    proposal: null,
    verdict: null,
    execution: null,
    postSnapshot: null,
    timings: { monitorMs: 1, strategyMs: 2, riskMs: null, executionMs: null },
    errors: [],
  };
}

describe("cycle record (BOT_SPEC section 2)", () => {
  it("NO_ACTION record has every key, nulls where not applicable", () => {
    const rec = JSON.parse(JSON.stringify(toCycleRecord(base(), "id-1", { open: false, reason: null }, ASSETS)));
    expect(Object.keys(rec).sort()).toEqual(SPEC_KEYS);
    expect(rec.schemaVersion).toBe(3);
    expect(rec.assets).toEqual(ASSETS);
    expect(rec.risk).toBeNull();
    expect(rec.execution).toBeNull();
    expect(rec.costs).toEqual({ estimated: null, actual: null });
    expect(rec.market.venues[0].midPriceE8).toBe("18000000000"); // bigint -> string
    expect(rec.market.ticker).toBe("NVDA");
    expect(rec.session).toEqual({ state: "OPEN", reason: "REGULAR_HOURS", nyDate: "2026-12-01", nyTime: "10:00" });
    expect(rec.inventory.before).toHaveLength(2);
    expect(rec.inventory.after).toBeNull();
  });

  it("EXECUTED record serialises amounts as integer strings and computes the gap after", () => {
    const r = base();
    r.outcome = "EXECUTED";
    r.reasonCode = "APPROVED";
    r.ticker = "NVDA";
    r.snapshot = market([venue(84532, SCENARIO_1.base), venue(1301, SCENARIO_1.uni)]);
    r.verdict = { approved: true, reasonCode: "APPROVED", checks: [], buyChainId: 84532, sellChainId: 1301, estimated: costs } as unknown as RiskVerdict;
    const leg = { side: "BUY", chainId: 84532, attempt: 1, status: "CONFIRMED", txHash: "0xaa", amountIn: 4_000n * QUOTE, quotedAmountOut: 22n * STOCK, minAmountOut: 21n * STOCK, simulatedAmountOut: 22n * STOCK, amountOut: 22n * STOCK, deadline: 123n, gasUsed: 135_000n, effectiveGasPriceWei: 5n, l1FeeWei: 7n, blockNumber: 9n, revertReason: null, hookEvents: 1 } satisfies LegResult;
    r.execution = { outcome: "EXECUTED", reasonCode: "APPROVED", dryRun: false, legs: [leg], actual: costs };
    r.postSnapshot = market([venue(84532, 179_46000000n), venue(1301, 180_54000000n)]);

    const rec = JSON.parse(JSON.stringify(toCycleRecord(r, "id-2", { open: false, reason: null }, ASSETS)));
    expect(rec.costs.estimated.net).toBe("65973600");
    expect(rec.ticker).toBe("NVDA");
    expect(rec.costs.actual.gasUnitsBuy).toBe("220000");
    expect(rec.execution.legs[0]).toMatchObject({ status: "CONFIRMED", amountIn: "4000000000", gasUsed: "135000", blockNumber: 9, hookEvents: 1 });
    expect(rec.execution.gapAfterBps).toBe(60);
    expect(rec.inventory.after).toHaveLength(2);
    expect(rec.inventory.before[0]).toMatchObject({ chainId: 84532, quote: "100000000000", stocks: { NVDA: "600000000000000000000" } }); // $100k mUSDT, 600 mNVDA
  });

  it("summarises every market and merges inventory per chain across stocks", () => {
    const r = base();
    const nvda = market([venue(84532, 180_00000000n), venue(1301, 181_00000000n)], "NVDA");
    const aapl = market([venue(84532, 230_00000000n), venue(1301, 230_00000000n, { bot: { quote: 100_000n * QUOTE, stock: 7n * STOCK, eth: 1n } })], "AAPL");
    r.snapshots = [nvda, { ...aapl, priceError: "price API HTTP 502 for AAPL" }];
    r.evaluations = [{ ticker: "NVDA", snapshot: nvda, proposal: null, verdict: null, status: "NO_ACTION", reasonCode: "NO_GROSS_EDGE" }];
    const rec = JSON.parse(JSON.stringify(toCycleRecord(r, "id-4", { open: false, reason: null }, ASSETS)));
    expect(rec.markets).toEqual([
      { ticker: "NVDA", stockSymbol: "mNVDA", gapBps: 55, status: "NO_ACTION", reasonCode: "NO_GROSS_EDGE", priceError: null },
      { ticker: "AAPL", stockSymbol: "mAAPL", gapBps: 0, status: null, reasonCode: null, priceError: "price API HTTP 502 for AAPL" },
    ]);
    expect(rec.inventory.before).toHaveLength(2);
    expect(rec.inventory.before[1]).toEqual({ chainId: 1301, quote: "100000000000", eth: "20000000000000000", stocks: { NVDA: "600000000000000000000", AAPL: "7000000000000000000" } });
  });

  it("restart record follows the same shape", () => {
    const rec = restartedMidCycleRecord("id-3", "2026-12-01T09:00:00.000Z", "baseline-v1", "LIVE", ASSETS);
    expect(Object.keys(rec).sort()).toEqual(SPEC_KEYS);
    expect(rec.reasonCode).toBe("BOT_RESTARTED_MID_CYCLE");
  });
});

describe("cycles.jsonl", () => {
  it("appends one line per record and reads the most recent ones, skipping a torn line", () => {
    const file = path.join(mkdtempSync(path.join(os.tmpdir(), "jsonl-")), "logs", "cycles.jsonl");
    for (const id of ["a", "b", "c"]) appendRecord(file, toCycleRecord(base(), id, { open: false, reason: null }, ASSETS));
    appendFileSync(file, '{"schemaVersion":3,"cycleId":"torn');

    const recent = readRecentRecords(file, 3);
    expect(recent.map((r) => r.cycleId)).toEqual(["b", "c"]);
    expect(toRecentCycles(recent)[0]).toEqual({ startedAt: "2026-12-01T09:00:00.000Z", outcome: "NO_ACTION", reasonCode: "NO_GROSS_EDGE", gapBps: 0 });
  });
});
