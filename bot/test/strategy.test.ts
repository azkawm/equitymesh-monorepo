import { describe, expect, it } from "vitest";
import { parseEnv } from "../src/config/env";
import { policyFromEnv } from "../src/config/policy";
import { baselineStrategy, optimalSizeLocal } from "../src/strategy/baseline";
import { buildContext } from "../src/strategy/types";
import { localQuoter, market, QUOTE, SCENARIO_1, SCENARIO_3, STOCK, venue } from "./fixtures";

const policy = policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: "0x" + "11".repeat(32) }));

async function propose(m: ReturnType<typeof market>, calls = { n: 0 }) {
  return baselineStrategy.propose({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote: localQuoter(m, calls) });
}

describe("baseline-v1 strategy", () => {
  it("fork scenario 1: buys Base (176.40), sells Unichain (183.60), size ~4,219 mUSDT, gross ~+72.33", async () => {
    const calls = { n: 0 };
    const p = await propose(market([venue(84532, SCENARIO_1.base), venue(1301, SCENARIO_1.uni)]), calls);
    expect(p.action).toBe("ARBITRAGE");
    expect(p.buyChainId).toBe(84532);
    expect(p.sellChainId).toBe(1301);
    expect(p.quoteIn! > 4_200n * QUOTE && p.quoteIn! < 4_240n * QUOTE).toBe(true);
    expect(p.expectedGross! > 72n * QUOTE && p.expectedGross! < 73n * QUOTE).toBe(true);
    expect(calls.n).toBe(2); // only the final size is quoted live
  });

  it("three venues: buys the cheapest, sells the richest, ignores the middle one", async () => {
    const p = await propose(
      market([venue(84532, 180_00000000n), venue(1301, SCENARIO_1.uni), venue(11155111, SCENARIO_1.base)]),
    );
    expect(p.action).toBe("ARBITRAGE");
    expect(p.buyChainId).toBe(11155111);
    expect(p.sellChainId).toBe(1301);
  });

  it("fork scenario 3: 0.40% gap is below round-trip fees -> NO_GROSS_EDGE", async () => {
    const p = await propose(market([venue(84532, SCENARIO_3.base), venue(1301, SCENARIO_3.uni)]));
    expect(p.action).toBe("NO_ACTION");
    expect(p.reasonCode).toBe("NO_GROSS_EDGE");
  });

  it("equal prices -> NO_GROSS_EDGE", async () => {
    const p = await propose(market([venue(84532, 180_00000000n), venue(1301, 180_00000000n)]));
    expect(p.reasonCode).toBe("NO_GROSS_EDGE");
  });

  it("fork scenario 4: one venue paused -> INSUFFICIENT_ACTIVE_VENUES", async () => {
    const paused = venue(1301, SCENARIO_1.uni, { hook: { paused: true, maxQuotePerSwap: 0n, maxStockPerSwap: 0n } });
    const p = await propose(market([venue(84532, SCENARIO_1.base), paused]));
    expect(p.reasonCode).toBe("INSUFFICIENT_ACTIVE_VENUES");
  });

  it("stays inside the buy venue's hook limit", () => {
    const buy = venue(84532, 162_00000000n, { hook: { paused: false, maxQuotePerSwap: 2_000n * QUOTE, maxStockPerSwap: 0n } });
    expect(optimalSizeLocal(buy, venue(1301, 198_00000000n)) <= 2_000n * QUOTE).toBe(true);
  });

  it("stays inside the sell venue's stock limit and inventory", () => {
    const sell = venue(1301, 198_00000000n, { bot: { quote: 0n, stock: 5n * STOCK, eth: 10n ** 16n } });
    const buy = venue(84532, 162_00000000n);
    const size = optimalSizeLocal(buy, sell);
    expect(size > 0n).toBe(true);
    expect(size < 5n * 180n * QUOTE).toBe(true); // 5 stock bought at ~162-170 USD is under 900 mUSDT
  });
});
