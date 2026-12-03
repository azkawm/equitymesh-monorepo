import { describe, expect, it } from "vitest";
import { priceE8FromSqrtPriceX96 } from "../src/math/price";
import { quoteExactInputLocal, zeroForOneFor } from "../src/math/swap";
import { QUOTE, SCENARIO_1, STOCK, venue } from "./fixtures";

const poolOf = (v: ReturnType<typeof venue>) => ({ sqrtPriceX96: v.sqrtPriceX96, liquidity: v.liquidity, lpFee: v.lpFee });
const near = (actual: bigint, expected: bigint, tol: bigint) =>
  expect(actual >= expected - tol && actual <= expected + tol, `${actual} vs ${expected} (+/-${tol})`).toBe(true);

describe("local v4 swap model vs fork-test quoter results", () => {
  // Fork scenario 1: Base pool at 176.40 USD, Unichain pool at 183.60 USD, both $500k mUSDT full range.
  const base = venue(84532, SCENARIO_1.base);
  const uni = venue(1301, SCENARIO_1.uni);

  it("buy leg: 4,219.03 mUSDT -> ~23.6467 stock on the 176.40 pool", () => {
    const { amountOut } = quoteExactInputLocal(poolOf(base), zeroForOneFor(true, true), 4_219_030_000n);
    near(amountOut, 23_646_700_000_000_000_000n, STOCK / 10_000n);
  });

  it("sell leg: 23.6467 stock -> ~4,291.36 mUSDT on the 183.60 pool", () => {
    const { amountOut } = quoteExactInputLocal(poolOf(uni), zeroForOneFor(true, false), 23_646_700_000_000_000_000n);
    near(amountOut, 4_291_360_000n, QUOTE / 100n);
  });

  it("moves the price in the right direction", () => {
    const buy = quoteExactInputLocal(poolOf(base), zeroForOneFor(true, true), 10_000n * QUOTE);
    const sell = quoteExactInputLocal(poolOf(base), zeroForOneFor(true, false), 50n * STOCK);
    expect(priceE8FromSqrtPriceX96(buy.sqrtPriceAfter, true) > base.midPriceE8).toBe(true);
    expect(priceE8FromSqrtPriceX96(sell.sqrtPriceAfter, true) < base.midPriceE8).toBe(true);
  });

  it("round trip on one pool loses about the two LP fees", () => {
    const v = venue(84532, 180_00000000n);
    const amount = 1_000n * QUOTE; // $1k on a $500k pool
    const first = quoteExactInputLocal(poolOf(v), false, amount);
    const back = quoteExactInputLocal({ ...poolOf(v), sqrtPriceX96: first.sqrtPriceAfter }, true, first.amountOut).amountOut;
    near(amount - back, 5_985_000n, 20_000n); // ~$5.99 = 0.6% of $1k
  });

  it("zero input gives zero output", () => {
    expect(quoteExactInputLocal(poolOf(base), false, 0n).amountOut).toBe(0n);
  });
});
