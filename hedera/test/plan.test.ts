import { describe, expect, it } from "vitest";
import { priceE8FromSqrtPriceX96 } from "@equitymesh/core/price";
import {
  amountsFor,
  feeValueWeibar,
  hbarPriceE8,
  mintAmounts,
  parseUsdE8,
  poolOrder,
  startSqrtPriceX96,
  tinycentsToTinybars,
  WEIBAR_PER_TINYBAR,
} from "../src/plan";

// testnet exchange rate seen on 2026-12-05: 1 HBAR = 4.75 US cents
const RATE = { cent_equivalent: 142585, hbar_equivalent: 30000 };

describe("fees and HBAR price", () => {
  it("converts SaucerSwap tinycent fees to tinybars (rounded up)", () => {
    expect(tinycentsToTinybars(100_000_000_000n, RATE)).toBe(21_040_081_355n); // $10 pool creation ~ 210.4 HBAR
    expect(tinycentsToTinybars(500_000_000n, RATE)).toBe(105_200_407n); // $0.05 mint ~ 1.05 HBAR
  });

  it("adds a 5% buffer and returns whole tinybars as weibars", () => {
    const v = feeValueWeibar(100_000_000_000n, RATE);
    expect(v % WEIBAR_PER_TINYBAR).toBe(0n);
    expect(v / WEIBAR_PER_TINYBAR).toBe((21_040_081_355n * 10_500n) / 10_000n + 1n);
  });

  it("derives HBAR / USD with 8 decimals", () => {
    expect(hbarPriceE8(RATE)).toBe(4_752_833n);
  });
});

describe("amounts and pool", () => {
  it("parses USD prices", () => {
    expect(parseUsdE8("181.25")).toBe(181_25000000n);
    expect(parseUsdE8("180")).toBe(180_00000000n);
    expect(() => parseUsdE8("1e2")).toThrow(/not a USD price/);
  });

  it("sizes the pool, inventory and limits like the EVM deploy, in 8-decimal stock units", () => {
    const a = amountsFor(200_00000000n);
    expect(a.poolQuote).toBe(500_000_000_000n);
    expect(a.poolStock).toBe(2_500n * 10n ** 8n);
    expect(a.inventoryStock).toBe(500n * 10n ** 8n);
    expect(a.maxStockPerSwap).toBe(137_50000000n); // 125 * 1.1
    expect(a.stockInitialSupply).toBe(10_000n * 10n ** 8n);
  });

  it("orders tokens by address and starts the pool at the price", () => {
    const q = "0x0000000000000000000000000000000000501a01" as const;
    const s = "0x0000000000000000000000000000000000501a02" as const;
    const o = poolOrder(q, s);
    expect(o).toEqual({ token0: q, token1: s, stockIsCurrency0: false });
    expect(poolOrder(s, q).stockIsCurrency0).toBe(true);
    for (const s0 of [true, false]) {
      const back = priceE8FromSqrtPriceX96(startSqrtPriceX96(181_25000000n, s0), s0, 8);
      expect(Number(back - 181_25000000n)).toBeLessThanOrEqual(1);
      expect(Number(back - 181_25000000n)).toBeGreaterThanOrEqual(-2);
    }
    const a = amountsFor(200_00000000n);
    expect(mintAmounts(a, false)).toEqual({ amount0: a.poolQuote, amount1: a.poolStock });
  });
});
