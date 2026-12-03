import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { CircuitBreaker } from "../src/breaker/breaker";
import { parseEnv } from "../src/config/env";
import { policyFromEnv } from "../src/config/policy";
import type { CycleOutcome, CycleResult } from "../src/cycle";
import type { LegResult } from "../src/executor/executor";
import type { Costs } from "../src/math/costs";
import { market, QUOTE, STOCK, venue } from "./fixtures";

const policy = policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: "0x" + "11".repeat(32) })); // 3 failures, $25/day, $10k mUSDT / $10k per stock min

const tmpFile = () => path.join(mkdtempSync(path.join(os.tmpdir(), "breaker-")), "breaker.json");

function cycle(outcome: CycleOutcome, reasonCode: string, extra: Partial<CycleResult> = {}): CycleResult {
  const now = new Date();
  return {
    startedAt: now,
    finishedAt: now,
    mode: "LIVE",
    strategyId: "baseline-v1",
    outcome,
    reasonCode,
    session: null,
    ticker: null,
    snapshot: market([venue(84532, 180_00000000n), venue(1301, 180_00000000n)]),
    snapshots: [],
    evaluations: [],
    proposal: null,
    verdict: null,
    execution: null,
    postSnapshot: null,
    timings: { monitorMs: 0, strategyMs: 0, riskMs: null, executionMs: null },
    errors: [],
    ...extra,
  };
}

const executedWithNet = (net: bigint) =>
  cycle("EXECUTED", "APPROVED", {
    execution: { outcome: "EXECUTED", reasonCode: "APPROVED", dryRun: false, legs: [], actual: { net } as Costs },
  });

describe("circuit breaker", () => {
  it("starts closed", () => {
    expect(new CircuitBreaker(tmpFile(), policy).isOpen()).toBe(false);
  });

  it("opens on a PARTIAL fill and stays open across restarts", () => {
    const file = tmpFile();
    const b = new CircuitBreaker(file, policy);
    b.record(cycle("PARTIAL", "LEG_FAILED"));
    expect(b.isOpen()).toBe(true);
    expect(b.state.reason).toBe("UNRESOLVED_PARTIAL");
    expect(new CircuitBreaker(file, policy).isOpen()).toBe(true); // persisted
  });

  it("opens after 3 consecutive execution failures; RPC errors do not count; success resets", () => {
    const b = new CircuitBreaker(tmpFile(), policy);
    b.record(cycle("FAILED", "BOTH_LEGS_FAILED"));
    b.record(cycle("FAILED", "RPC_ERROR"));
    b.record(cycle("FAILED", "LEG_SIMULATION_FAILED"));
    expect(b.isOpen()).toBe(false);
    b.record(executedWithNet(QUOTE));
    expect(b.state.consecutiveFailed).toBe(0);
    for (let i = 0; i < 3; i++) b.record(cycle("FAILED", "BOTH_LEGS_FAILED"));
    expect(b.state.reason).toBe("CONSECUTIVE_FAILURES");
  });

  it("opens when the 24h realized loss exceeds the limit", () => {
    const b = new CircuitBreaker(tmpFile(), policy);
    b.record(executedWithNet(-15n * QUOTE));
    expect(b.isOpen()).toBe(false);
    b.record(executedWithNet(-12n * QUOTE));
    expect(b.dailyNet()).toBe(-27n * QUOTE);
    expect(b.state.reason).toBe("DAILY_LOSS_LIMIT");
  });

  it("forgets PnL older than 24h", () => {
    let now = Date.now();
    const b = new CircuitBreaker(tmpFile(), policy, () => now);
    b.record(executedWithNet(-20n * QUOTE));
    now += 25 * 60 * 60 * 1000;
    b.record(executedWithNet(-20n * QUOTE));
    expect(b.isOpen()).toBe(false);
  });

  it("opens on low quote inventory after a trade", () => {
    const b = new CircuitBreaker(tmpFile(), policy);
    const low = market([venue(84532, 180_00000000n, { bot: { quote: 5_000n * QUOTE, stock: 600n * STOCK, eth: 10n ** 16n } }), venue(1301, 180_00000000n)]);
    b.record(cycle("EXECUTED", "APPROVED", { postSnapshot: low }));
    expect(b.state.reason).toBe("LOW_INVENTORY");
  });

  it("checks every stock by value; the traded one uses its post-trade balances", () => {
    const ok = (t: string) => market([venue(84532, 180_00000000n), venue(1301, 180_00000000n)], t);
    // 50 stock x $180 = $9,000 < $10,000 minimum, on a stock that was not traded this cycle
    const lowAapl = market([venue(84532, 180_00000000n), venue(1301, 180_00000000n, { bot: { quote: 100_000n * QUOTE, stock: 50n * STOCK, eth: 10n ** 16n } })], "AAPL");
    const b = new CircuitBreaker(tmpFile(), policy);
    b.record(cycle("NO_ACTION", "NO_GROSS_EDGE", { snapshots: [ok("NVDA"), ok("AAPL")] }));
    expect(b.isOpen()).toBe(false);
    b.record(cycle("EXECUTED", "APPROVED", { snapshots: [ok("NVDA"), lowAapl], postSnapshot: ok("NVDA") }));
    expect(b.state.reason).toBe("LOW_INVENTORY");
    expect(b.state.detail).toContain("mAAPL");

    // a low pre-trade balance is replaced by the traded market's post-trade snapshot
    const b2 = new CircuitBreaker(tmpFile(), policy);
    b2.record(cycle("EXECUTED", "APPROVED", { snapshots: [lowAapl], postSnapshot: ok("AAPL") }));
    expect(b2.isOpen()).toBe(false);
  });

  it("keeps the hash of a timed-out leg and opens", () => {
    const b = new CircuitBreaker(tmpFile(), policy);
    const leg = { side: "BUY", chainId: 84532, attempt: 1, status: "TIMEOUT", txHash: "0xabc" } as unknown as LegResult;
    b.record(cycle("HALTED", "LEG_TIMEOUT_UNRESOLVED", { execution: { outcome: "TIMEOUT", reasonCode: "LEG_TIMEOUT_UNRESOLVED", dryRun: false, legs: [leg], actual: null } }));
    expect(b.state.reason).toBe("LEG_TIMEOUT_UNRESOLVED");
    expect(b.state.pendingTx).toEqual([expect.objectContaining({ chainId: 84532, hash: "0xabc" })]);
  });

  it("ignores ticks that ran while open, and only --resume closes it", () => {
    const b = new CircuitBreaker(tmpFile(), policy);
    b.open("UNRESOLVED_PARTIAL");
    b.record(cycle("HALTED", "CIRCUIT_BREAKER_OPEN"));
    expect(b.isOpen()).toBe(true);
    b.resume();
    expect(b.isOpen()).toBe(false);
    expect(b.state.pendingTx).toEqual([]);
  });
});

describe("circuit breaker state file", () => {
  it("refuses a v2 (mIDR) state file instead of mixing units", () => {
    const file = tmpFile();
    writeFileSync(file, JSON.stringify({ version: 2, open: false, reason: null, detail: null, openedAt: null, consecutiveFailed: 0, pnl: [{ at: new Date().toISOString(), net: "-2000000" }], pendingTx: [] }));
    expect(() => new CircuitBreaker(file, policy)).toThrow(/state version 2, expected 3/);
  });

  it("writes version 3", () => {
    const file = tmpFile();
    new CircuitBreaker(file, policy).open("UNRESOLVED_PARTIAL");
    expect(new CircuitBreaker(file, policy).state.version).toBe(3);
  });
});
