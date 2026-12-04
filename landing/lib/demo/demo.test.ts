import { describe, expect, it } from "vitest";
import { simulateArbitrage, spread } from "./amm";
import { buildScenarios, DEMO_INPUTS, SCENARIO_ORDER } from "./scenarios";
import { canTransition, isTerminal, type Phase } from "./state-machine";

describe("amm", () => {
  // Reference formulas, verbatim from the landing brief.
  const g = 1 - 0.003;
  const q = 10;
  const buyCost = (245000 * q) / ((1000 - q) * g);
  const sellRevenue = (255000 * g * q) / (1000 + g * q);
  const pnl = sellRevenue - buyCost - 5;
  const postBuy = (245000 + buyCost) / (1000 - q);
  const postSell = (255000 - sellRevenue) / (1000 + q);

  const r = simulateArbitrage(DEMO_INPUTS);

  it("matches the brief's formulas", () => {
    expect(r.buyCost).toBeCloseTo(buyCost, 9);
    expect(r.sellRevenue).toBeCloseTo(sellRevenue, 9);
    expect(r.net).toBeCloseTo(pnl, 9);
    expect(r.buySpotAfter).toBeCloseTo(postBuy, 9);
    expect(r.sellSpotAfter).toBeCloseTo(postSell, 9);
    expect(r.spreadAfter).toBeCloseTo(spread(postBuy, postSell), 9);
  });

  it("uses the midpoint convention for the 245 / 255 spread", () => {
    expect(spread(245, 255)).toBeCloseTo(4, 12);
  });

  it("breaks the gross result into spot edge, impact and fees exactly", () => {
    expect(r.spotEdge - r.priceImpact - r.lpFees).toBeCloseTo(r.gross, 9);
    expect(r.gross - r.fixedCosts).toBeCloseTo(r.net, 9);
  });

  it("closes most of the gap", () => {
    expect(r.spreadAfter).toBeLessThan(r.spreadBefore / 10);
  });
});

describe("scenarios", () => {
  const scenarios = buildScenarios();

  it.each(SCENARIO_ORDER)("%s only moves along legal transitions and ends terminal", (id) => {
    let phase: Phase = "idle";
    for (const step of scenarios[id].steps) {
      expect(canTransition(phase, step.phase), `${phase} -> ${step.phase}`).toBe(true);
      phase = step.phase;
    }
    expect(isTerminal(phase)).toBe(true);
  });

  it("profitable passes every check and completes", () => {
    const s = scenarios.profitable;
    expect(s.policy.every((c) => c.status === "pass")).toBe(true);
    expect(s.outcome.kind).toBe("completed");
  });

  it("stale rejects on freshness before anything is submitted", () => {
    const s = scenarios.stale;
    expect(s.policy.find((c) => c.id === "freshness")?.status).toBe("rejected");
    expect(s.steps.some((step) => step.phase === "executing")).toBe(false);
    expect(s.outcome.kind).toBe("rejected");
  });

  it("partial never reports a settled result", () => {
    const s = scenarios.partial;
    expect(s.outcome.kind).toBe("partial");
    expect(s.steps.some((step) => step.phase === "completed")).toBe(false);
    if (s.outcome.kind === "partial") expect(s.outcome.unwindEstimate).toBeLessThan(0);
  });

  it("contains no transaction hashes", () => {
    const text = JSON.stringify(scenarios);
    expect(text).not.toMatch(/0x[0-9a-f]{16,}/i);
  });
});
