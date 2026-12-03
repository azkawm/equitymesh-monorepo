import { describe, expect, it } from "vitest";
import {
  deviationBps,
  gapBps,
  mulDivUp,
  priceE8FromSqrtPriceX96,
  sqrt,
  sqrtPriceX96FromPriceE8,
  stockToQuote,
  weiToQuote,
} from "../src/math/price";

describe("price math (ports of PriceMath.sol)", () => {
  it("matches a 180 USD pool as DeployEquityMesh initialises it", () => {
    // ceil(sqrt(180e8 / 1e20) * 2^96); forge printed this pool as 179.9999 USD (17999999999 e8).
    expect(sqrtPriceX96FromPriceE8(180_00000000n, true)).toBe(1062957342685774261776611n);
    expect(priceE8FromSqrtPriceX96(1062957342685774261776611n, true)).toBe(17_999_999_999n);
  });

  it("round-trips price -> sqrtPrice -> price within 1 unit, both token orderings", () => {
    for (const stockIs0 of [true, false]) {
      for (const p of [1n, 176_40000000n, 180_00000000n, 183_60000000n, 123_45678901n, 500_00000000n, 3_000_00000000n]) {
        const back = priceE8FromSqrtPriceX96(sqrtPriceX96FromPriceE8(p, stockIs0), stockIs0);
        expect(back >= p - 1n && back <= p + 1n).toBe(true);
      }
    }
  });

  it("price increases with sqrtPrice when the stock is currency0", () => {
    const a = priceE8FromSqrtPriceX96(sqrtPriceX96FromPriceE8(180_00000000n, true), true);
    const b = priceE8FromSqrtPriceX96(sqrtPriceX96FromPriceE8(181_80000000n, true), true);
    expect(b > a).toBe(true);
  });

  it("deviation and gap truncate toward zero like Solidity", () => {
    expect(deviationBps(176_40000000n, 180_00000000n)).toBe(-200);
    expect(deviationBps(183_59999999n, 180_00000000n)).toBe(199);
    expect(gapBps(176_39999999n, 183_59999999n)).toBe(408); // fork scenario 1
  });

  it("converts amounts (mUSDT has 6 decimals)", () => {
    expect(stockToQuote(10n ** 18n, 180_00000000n)).toBe(180_000_000n); // 1 stock at 180 USD = 180.000000 mUSDT
    expect(weiToQuote(10n ** 18n, 3_000_00000000n)).toBe(3_000_000_000n); // 1 ETH at 3,000 USD
  });

  it("integer helpers", () => {
    expect(sqrt(0n)).toBe(0n);
    expect(sqrt(99n)).toBe(9n);
    expect(sqrt(10n ** 34n)).toBe(10n ** 17n);
    expect(mulDivUp(10n, 1n, 3n)).toBe(4n);
    expect(mulDivUp(9n, 1n, 3n)).toBe(3n);
  });
});
