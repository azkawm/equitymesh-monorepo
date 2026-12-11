import { describe, expect, it } from "vitest";
import { mulDiv, priceE8FromSqrtPriceX96, SCALE, sqrt, sqrtPriceX96FromPriceE8 } from "../src/math/price";
import { quoteExactInputLocal } from "../src/math/swap";
import { buildNoiseConfig, decimalToUnits, parseNoiseEnv } from "../src/noise/config";
import { MIN_MOVE_BPS, planNoise, planPush, randomInt, randomPushBps, type NoisePool } from "../src/noise/plan";
import { QUOTE, STOCK } from "./fixtures";

const KEY = "0x" + "22".repeat(32);
const REF = 180_00000000n; // 180 USD

/** $500k mUSDT full-range pool at `priceE8`, like the live pools; hook caps $25k / 153 stock. */
function pool(priceE8: bigint, stockIsCurrency0 = true, overrides: Partial<NoisePool> = {}): NoisePool {
  const quoteDepth = 500_000n * QUOTE;
  const stockDepth = mulDiv(quoteDepth, SCALE, priceE8);
  return {
    sqrtPriceX96: sqrtPriceX96FromPriceE8(priceE8, stockIsCurrency0),
    liquidity: sqrt(quoteDepth * stockDepth),
    lpFee: 3000,
    stockIsCurrency0,
    maxQuotePerSwap: 25_000n * QUOTE,
    maxStockPerSwap: 153n * STOCK,
    ...overrides,
  };
}
const rich = { quote: 400_000n * QUOTE, stock: 500n * STOCK };
const priceAfter = (p: NoisePool, zeroForOne: boolean, amountIn: bigint) =>
  priceE8FromSqrtPriceX96(quoteExactInputLocal(p, zeroForOne, amountIn).sqrtPriceAfter, p.stockIsCurrency0);
const bpsOff = (a: bigint, b: bigint) => Number(((a - b) * 10_000n) / b);

describe("noise trader: planPush", () => {
  for (const stockIsCurrency0 of [true, false]) {
    describe(`stock is currency${stockIsCurrency0 ? 0 : 1}`, () => {
      it("+4%: buys stock with mUSDT and lands on the target", () => {
        const p = pool(REF, stockIsCurrency0);
        const plan = planPush(p, rich, REF, 400, REF);
        expect(plan.action).toBe("SWAP");
        if (plan.action !== "SWAP") return;
        expect(plan.stockIn).toBe(false);
        expect(plan.targetE8).toBe(187_20000000n);
        expect(plan.capped).toBe(false);
        // ~$9.9k on a $500k pool (matches the live pools), well under the $25k hook cap
        expect(plan.amountIn > 9_800n * QUOTE && plan.amountIn < 10_100n * QUOTE).toBe(true);
        expect(Math.abs(bpsOff(priceAfter(p, plan.zeroForOne, plan.amountIn), plan.targetE8))).toBeLessThanOrEqual(1);
      });

      it("-4%: sells stock for mUSDT and lands on the target", () => {
        const p = pool(REF, stockIsCurrency0);
        const plan = planPush(p, rich, REF, -400, REF);
        expect(plan.action).toBe("SWAP");
        if (plan.action !== "SWAP") return;
        expect(plan.stockIn).toBe(true);
        expect(plan.targetE8).toBe(172_80000000n);
        expect(Math.abs(bpsOff(priceAfter(p, plan.zeroForOne, plan.amountIn), plan.targetE8))).toBeLessThanOrEqual(1);
      });
    });
  }

  it("targets the reference, not the pool: a pool already +3% only moves the remaining ~1%", () => {
    const current = 185_40000000n; // +3%
    const plan = planPush(pool(current), rich, REF, 400, current);
    expect(plan.action).toBe("SWAP");
    if (plan.action !== "SWAP") return;
    expect(plan.targetE8).toBe(187_20000000n);
    expect(plan.amountIn < 3_000n * QUOTE).toBe(true);
  });

  it("a pool above the target is pushed DOWN to it (mean reversion)", () => {
    const current = 190_00000000n; // +5.6%
    const plan = planPush(pool(current), rich, REF, 400, current);
    expect(plan.action === "SWAP" && plan.stockIn).toBe(true);
  });

  it("skips when the pool is already within MIN_MOVE_BPS of the target", () => {
    const target = 187_20000000n;
    const current = (target * BigInt(10_000 - MIN_MOVE_BPS + 10)) / 10_000n;
    expect(planPush(pool(current), rich, REF, 400, current)).toMatchObject({ action: "SKIP", reason: "TOO_CLOSE" });
  });

  it("caps the input at 99% of the hook limit and flags it", () => {
    const p = pool(REF, true, { maxQuotePerSwap: 5_000n * QUOTE });
    const plan = planPush(p, rich, REF, 400, REF);
    expect(plan).toMatchObject({ action: "SWAP", capped: true, amountIn: 4_950n * QUOTE });
  });

  it("skips when the wallet lacks the input token", () => {
    const plan = planPush(pool(REF), { quote: 1_000n * QUOTE, stock: rich.stock }, REF, 400, REF);
    expect(plan).toMatchObject({ action: "SKIP", reason: "LOW_INVENTORY" });
  });

  it("skips a pool without liquidity", () => {
    expect(planPush(pool(REF, true, { liquidity: 0n }), rich, REF, 400, REF)).toMatchObject({ action: "SKIP", reason: "NO_LIQUIDITY" });
  });
});

describe("noise trader: planNoise", () => {
  it("flips direction when the wallet is short of the drawn side's token", () => {
    const plan = planNoise(pool(REF), { quote: 100n * QUOTE, stock: rich.stock }, REF, 400, REF);
    expect(plan).toMatchObject({ action: "SWAP", pushBps: -400, stockIn: true });
  });

  it("flips direction when the pool already sits at the drawn target", () => {
    const current = 187_20000000n;
    const plan = planNoise(pool(current), rich, REF, 400, current);
    expect(plan).toMatchObject({ action: "SWAP", pushBps: -400 });
  });

  it("reports the first reason when neither direction works", () => {
    const plan = planNoise(pool(REF), { quote: 0n, stock: 0n }, REF, 400, REF);
    expect(plan).toMatchObject({ action: "SKIP", reason: "LOW_INVENTORY" });
  });
});

describe("noise trader: randomness", () => {
  it("randomInt covers both ends", () => {
    expect(randomInt(180, 600, () => 0)).toBe(180);
    expect(randomInt(180, 600, () => 0.999999)).toBe(600);
  });

  it("randomPushBps stays in the band, both signs", () => {
    const seq = [0, 0.1, 0.999999, 0.9];
    let i = 0;
    const rand = () => seq[i++ % seq.length]!;
    expect(randomPushBps(350, 450, rand)).toBe(-350);
    expect(randomPushBps(350, 450, rand)).toBe(450);
  });
});

describe("noise trader: config", () => {
  it("defaults to off and needs no key then", () => {
    const env = parseNoiseEnv({});
    expect(env.NOISE_MODE).toBe("off");
    expect(env.NOISE_MIN_PUSH_BPS).toBe(350);
    expect(env.NOISE_MAX_PUSH_BPS).toBe(450);
    expect(env.NOISE_MIN_PAUSE_SEC).toBe(180);
    expect(env.NOISE_MAX_PAUSE_SEC).toBe(600);
    expect(env.NOISE_SETTLE_GAP_BPS).toBe(100);
    expect(env.NOISE_SETTLE_TIMEOUT_SEC).toBe(600);
  });

  it("live needs the key and a stop time", () => {
    expect(() => parseNoiseEnv({ NOISE_MODE: "live" })).toThrow(/NOISE_TRADER_PRIVATE_KEY/);
    expect(() => parseNoiseEnv({ NOISE_MODE: "live", NOISE_TRADER_PRIVATE_KEY: KEY })).toThrow(/NOISE_UNTIL/);
    expect(() => parseNoiseEnv({ NOISE_MODE: "live", NOISE_TRADER_PRIVATE_KEY: KEY, NOISE_UNTIL: "2026-12-10" })).toThrow(/NOISE_UNTIL/);
    const env = parseNoiseEnv({ NOISE_MODE: "live", NOISE_TRADER_PRIVATE_KEY: KEY, NOISE_UNTIL: "2026-12-10T23:59:59+07:00" });
    expect(new Date(env.NOISE_UNTIL!).toISOString()).toBe("2026-12-10T16:59:59.000Z");
  });

  it("rejects inverted ranges and unknown modes", () => {
    expect(() => parseNoiseEnv({ NOISE_MIN_PUSH_BPS: "500", NOISE_MAX_PUSH_BPS: "400" })).toThrow(/NOISE_MIN_PUSH_BPS/);
    expect(() => parseNoiseEnv({ NOISE_MIN_PAUSE_SEC: "700" })).toThrow(/NOISE_MIN_PAUSE_SEC/);
    expect(() => parseNoiseEnv({ NOISE_MODE: "on" })).toThrow(/NOISE_MODE/);
  });

  it("never picks up the bot's or the deployer's key", () => {
    const env = parseNoiseEnv({ BOT_PRIVATE_KEY: KEY, DEPLOYER_PRIVATE_KEY: KEY }) as Record<string, unknown>;
    expect(env.BOT_PRIVATE_KEY).toBeUndefined();
    expect(env.DEPLOYER_PRIVATE_KEY).toBeUndefined();
  });

  it("uses the three EVM chains and every stock by default; refuses a key for another wallet", () => {
    const off = buildNoiseConfig(parseNoiseEnv({}));
    expect(off.chains.map((c) => c.chainId)).toEqual([84532, 1301, 11155111]);
    expect(off.chains[0]!.pools.map((p) => p.ticker).sort()).toEqual(["AAPL", "MSFT", "NVDA", "ZM"]);
    expect(off.account).toBeNull();
    expect(() => buildNoiseConfig(parseNoiseEnv({ NOISE_MODE: "dry", NOISE_TRADER_PRIVATE_KEY: KEY }))).toThrow(/deployed for noise trader/);
  });

  it("filters chains and stocks", () => {
    const c = buildNoiseConfig(parseNoiseEnv({ NOISE_CHAINS: "84532", NOISE_STOCKS: "NVDA" }));
    expect(c.chains.map((x) => [x.chainId, x.pools.map((p) => p.ticker)])).toEqual([[84532, ["NVDA"]]]);
    // pushes only on Base, but still watches every EVM chain and stock for the bot's answer
    expect(c.watchChains.map((x) => x.chainId)).toEqual([84532, 1301, 11155111]);
    expect(c.watchChains[1]!.pools.map((p) => p.ticker).sort()).toEqual(["AAPL", "MSFT", "NVDA", "ZM"]);
    expect(() => buildNoiseConfig(parseNoiseEnv({ NOISE_CHAINS: "999" }))).toThrow(/NOISE_CHAINS/);
  });

  it("converts the gas cap and ETH floor exactly", () => {
    expect(decimalToUnits("0.05", 9)).toBe(50_000_000n);
    expect(decimalToUnits("0.002", 18)).toBe(2_000_000_000_000_000n);
    expect(decimalToUnits("3", 9)).toBe(3_000_000_000n);
  });
});
