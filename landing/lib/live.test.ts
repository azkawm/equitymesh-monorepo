import { describe, expect, it } from "vitest";
import { ago, musdt, toLiveView, type LiveHealth, type LiveStatus } from "./live";

const status: LiveStatus = {
  mode: "DRY_RUN",
  session: { state: "CLOSED", reason: "WEEKEND" },
  breakerOpen: false,
  cycleCount: 2242,
  firstCycleAt: "2026-12-04T14:02:22.675Z",
  priceSource: { source: "api", provider: "simulation" },
};
const healthy: LiveHealth = { bot: { alive: true, lastCycleAgeSec: 9 } };
const trade = { startedAt: "2026-12-04T18:21:39.188Z", ticker: "NVDA", outcome: "EXECUTED", actualNet: "10232675", estimatedNet: "10232785" };

describe("live panel", () => {
  it("formats amounts and ages", () => {
    expect(musdt("10232675")).toBe("+10.23 mUSDT");
    expect(musdt("-1500000")).toBe("−1.50 mUSDT");
    expect(ago(9)).toBe("9s ago");
    expect(ago(29_000)).toBe("8h ago");
  });

  it("shows what the API says, and discloses simulated prices", () => {
    const v = toLiveView(status, healthy, trade);
    expect(v.rows.map((r) => [r.k, r.v])).toEqual([
      ["Bot", "Running, last cycle 9s ago"],
      ["Mode", "Dry run (simulates, sends nothing)"],
      ["Cycles", "2,242 since Dec 4 (UTC)"],
      ["US Market", "Closed, weekend"],
      ["Latest Live Trade", "NVDA, Dec 4, +10.23 mUSDT"],
    ]);
    expect(v.simulated).toBe(true);
  });

  it("says when the bot is stalled, the breaker is open, or there is no trade yet", () => {
    const v = toLiveView({ ...status, breakerOpen: true, priceSource: { source: "api", provider: "pyth" } }, { bot: { alive: false, lastCycleAgeSec: 600 } }, null);
    expect(v.rows.find((r) => r.k === "Bot")).toEqual({ k: "Bot", v: "Stalled, last cycle 10m ago", tone: "danger" });
    expect(v.rows.find((r) => r.k === "Breaker")?.tone).toBe("warning");
    expect(v.rows.at(-1)).toEqual({ k: "Latest Live Trade", v: "None yet" });
    expect(v.simulated).toBe(false);
  });
});
