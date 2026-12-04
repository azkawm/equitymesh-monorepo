import { describe, expect, it } from "vitest";
import { listCycles } from "./data";
import { needsAttention, summarize } from "./derive";
import { bps, units } from "./format";
import { MOCK_CYCLES } from "./mock/fixtures";

describe("format", () => {
  it("formats raw units without floats", () => {
    expect(units("136182225", 6)).toBe("136.18");
    expect(units("-138464", 6)).toBe("−0.13");
    expect(units("1000000000000000000", 18, 4)).toBe("1.0000");
    expect(units("123456789012345678901234567890", 18, 2)).toBe("123,456,789,012.34");
    expect(bps(61)).toBe("0.61%");
  });
});

describe("fixtures follow the bot's rules", () => {
  it.each(MOCK_CYCLES.map((c) => [c.cycleId, c] as const))("%s", (_id, c) => {
    expect(c.schemaVersion).toBe(3);
    // approval matches the checks: approved iff every check passes, else the first failing code
    if (c.risk) {
      const first = c.risk.checks.find((x) => !x.pass);
      expect(c.risk.approved).toBe(!first);
      expect(c.risk.reasonCode).toBe(first?.code ?? "APPROVED");
      // the record's own code agrees with the engine for rejections and approvals
      if (c.outcome === "REJECTED") expect(c.reasonCode).toBe(c.risk.reasonCode);
      if (c.outcome === "EXECUTED" || c.outcome === "SIMULATED") expect(c.risk.approved).toBe(true);
    }
    // costs identities hold exactly in raw units
    for (const k of [c.costs.estimated, c.costs.actual]) {
      if (!k) continue;
      const B = BigInt;
      expect(B(k.midEdge) - B(k.lpFeeBuy) - B(k.lpFeeSell) - B(k.priceImpact)).toBe(B(k.gross));
      expect(B(k.gross) - B(k.gasBuy) - B(k.gasSell) - B(k.rebalanceReserve)).toBe(B(k.net));
    }
    // actual costs only when both legs confirmed
    const allConfirmed = c.execution?.legs.every((l) => l.status === "CONFIRMED") ?? false;
    expect(c.costs.actual !== null).toBe(c.outcome === "EXECUTED" && allConfirmed);
    // no invented transaction hashes
    for (const l of c.execution?.legs ?? []) expect(l.txHash).toBeNull();
  });
});

describe("derive", () => {
  it("summarizes the log per BOT_SPEC §2.4", async () => {
    const s = summarize([...(await listCycles())].reverse());
    expect(s.cycles).toBe(MOCK_CYCLES.length);
    expect(s.live.executed).toBe(2);
    expect(s.live.partial).toBe(1);
    expect(s.rejectionsByReason.map((r) => r.reasonCode).sort()).toEqual(["NET_PROFIT_BELOW_MINIMUM", "ORACLE_STALE", "POOL_ORACLE_DEVIATION"]);
    expect(s.realizedNet).toBeGreaterThan(0n);
  });

  it("flags the open breaker and the one-sided position", () => {
    const items = needsAttention(MOCK_CYCLES);
    expect(items.map((i) => i.kind)).toEqual(["breaker", "exposure"]);
    expect(items[1].cycleId).toBe("mock-0010");
  });

  it("is empty when the breaker is closed", () => {
    expect(needsAttention(MOCK_CYCLES.slice(0, 9))).toEqual([]);
  });
});
