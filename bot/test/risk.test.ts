import { describe, expect, it } from "vitest";
import { parseEnv } from "../src/config/env";
import { policyFromEnv } from "../src/config/policy";
import { estimatedLegGas, evaluateProposal, type HookState } from "../src/risk/riskEngine";
import { baselineStrategy } from "../src/strategy/baseline";
import { buildContext, type Proposal } from "../src/strategy/types";
import type { VenueSnapshot } from "../src/monitor/types";
import { localQuoter, market, QUOTE, SCENARIO_1, SCENARIO_2, STOCK, venue } from "./fixtures";

const policy = policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: "0x" + "11".repeat(32) }));
const liveHook: HookState = { paused: false, maxQuotePerSwap: 25_000n * QUOTE, maxStockPerSwap: 153n * STOCK };

async function run(venues: VenueSnapshot[], hooks: Record<number, HookState> = {}, mutate?: (p: Proposal) => Proposal) {
  const m = market(venues);
  const quote = localQuoter(m);
  let p = await baselineStrategy.propose({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote });
  if (mutate) p = mutate(p);
  return evaluateProposal(p, m, policy, { quote, readHookState: async (id) => hooks[id] ?? liveHook, now: () => 42 });
}

const scenario1 = () => [venue(84532, SCENARIO_1.base), venue(1301, SCENARIO_1.uni)];
const failing = (v: Awaited<ReturnType<typeof run>>) => v.checks.filter((c) => !c.pass).map((c) => c.code);

describe("risk engine (port of ForkArbBase._riskEngine)", () => {
  it("approves fork scenario 1 with net ~+68.08 USD and runs all 8 checks", async () => {
    const v = await run(scenario1());
    expect(v.approved).toBe(true);
    expect(v.reasonCode).toBe("APPROVED");
    expect(v.checks).toHaveLength(8);
    expect(v.estimated.net > 67n * QUOTE && v.estimated.net < 69n * QUOTE).toBe(true);
    expect(v.decidedAt).toBe(42);
  });

  it("re-quotes instead of trusting the proposal's expectations", async () => {
    const v = await run(scenario1(), {}, (p) => ({ ...p, expectedGross: 1_000_000n * QUOTE, expectedQuoteOut: 1n }));
    expect(v.estimated.gross < 73n * QUOTE).toBe(true);
  });

  it("fork scenario 2: positive gross, net below minimum -> NET_PROFIT_BELOW_MINIMUM", async () => {
    const v = await run([venue(84532, SCENARIO_2.base), venue(1301, SCENARIO_2.uni)]);
    expect(v.estimated.gross > 0n).toBe(true);
    expect(v.reasonCode).toBe("NET_PROFIT_BELOW_MINIMUM");
  });

  it("stale oracle is reported first", async () => {
    const stale = scenario1().map((x) => ({ ...x, oracle: { ...x.oracle, ageSec: 7_200 } }));
    const v = await run(stale);
    expect(v.reasonCode).toBe("ORACLE_STALE");
  });

  it("pool far from oracle -> POOL_ORACLE_DEVIATION", async () => {
    const v = await run([venue(84532, 153_00000000n), venue(1301, SCENARIO_1.uni)]); // -15%
    expect(v.reasonCode).toBe("POOL_ORACLE_DEVIATION");
  });

  it("venue paused between snapshot and risk check -> VENUE_PAUSED", async () => {
    const v = await run(scenario1(), { 1301: { ...liveHook, paused: true } });
    expect(v.reasonCode).toBe("VENUE_PAUSED");
  });

  it("hook limit lowered between snapshot and risk check -> HOOK_LIMIT_EXCEEDED", async () => {
    const v = await run(scenario1(), { 84532: { ...liveHook, maxQuotePerSwap: 1_000n * QUOTE } });
    expect(v.reasonCode).toBe("HOOK_LIMIT_EXCEEDED");
  });

  it("no ETH for gas -> INSUFFICIENT_INVENTORY", async () => {
    const [a, b] = scenario1();
    const v = await run([{ ...a!, bot: { ...a!.bot, eth: 0n } }, b!]);
    expect(failing(v)).toContain("INSUFFICIENT_INVENTORY");
  });

  it("size above policy max -> SIZE_ABOVE_MAX", async () => {
    const v = await run(scenario1(), {}, (p) => ({ ...p, quoteIn: 21_000n * QUOTE }));
    expect(failing(v)).toContain("SIZE_ABOVE_MAX");
  });
});

describe("estimated leg gas", () => {
  it("uses each venue's own swap gas (Sepolia legs cost more)", () => {
    const l2 = venue(84532, 180_00000000n);
    const sep = venue(11155111, 180_00000000n, { gas: { gasPriceWei: 20_000_000n, l1FeeWeiPerSwap: 0n, swapGasUnits: 300_000n } });
    expect(estimatedLegGas(l2).gasUnits).toBe(160_000n);
    expect(estimatedLegGas(sep).gasUnits).toBe(300_000n);
  });
});
