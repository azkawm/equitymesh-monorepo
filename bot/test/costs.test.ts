import { describe, expect, it } from "vitest";
import { computeCosts, legFeeQuote, minOutFromQuote, type CostInputs, type LegGas } from "../src/math/costs";
import { ETH_E8, QUOTE, STOCK } from "./fixtures";

/** Fork-test gas policy (ForkArbBase.SWAP_GAS_ESTIMATE): 220k units at 0.02 gwei, ETH 3,000 USD, no L1 fee. */
const FORK_SWAP_GAS = 220_000n;
const forkGas: LegGas = { gasUnits: FORK_SWAP_GAS, gasPriceWei: 20_000_000n, l1FeeWei: 0n, ethPriceE8: ETH_E8 };
const CENT = QUOTE / 100n;

/**
 * Fork scenario 1 (Base -2%, Unichain +2%, mNVDA at 180 USD) as printed by CrossChainArb.fork.t.sol.
 * The log prints mUSDT with 2 decimals and the stock with 4, so the inputs are those rounded figures
 * and the lines that depend on them get a 1-2 cent tolerance.
 */
const scenario1: CostInputs = {
  quoteIn: 4_219_030_000n, // 4,219.03 mUSDT
  stockOut: 23_646_700_000_000_000_000n, // 23.6467 mNVDA
  quoteOut: 4_291_360_000n, // 4,291.36 mUSDT
  buyMidE8: 176_39999999n, // 176.39999999 USD (pool at 176.40)
  sellMidE8: 183_59999999n, // 183.59999999 USD (pool at 183.60)
  buyLpFee: 3000,
  sellLpFee: 3000,
  buyGas: forkGas,
  sellGas: forkGas,
  rebalanceReserveBps: 10,
};

const near = (actual: bigint, expected: bigint, tolerance: bigint) =>
  expect(actual >= expected - tolerance && actual <= expected + tolerance, `${actual} not within ${tolerance} of ${expected}`).toBe(true);

describe("computeCosts (port of ForkArbBase._costs)", () => {
  it("reproduces fork scenario 1", () => {
    const c = computeCosts(scenario1);

    near(c.midEdge, 172_200_000n, CENT); //   +172.20
    expect(c.lpFeeBuy).toBe(12_657_090n); //   -12.657090 (exact: 0.30% of the input)
    near(c.lpFeeSell, 13_020_000n, CENT); //   -13.02
    near(c.priceImpact, 74_190_000n, 2n * CENT); // -74.19
    expect(c.gross).toBe(72_330_000n); //       +72.33
    expect(c.gasBuy).toBe(13_200n); //            -0.0132 (220k x 0.02 gwei x 3,000 USD)
    expect(c.gasSell).toBe(13_200n);
    expect(c.rebalanceReserve).toBe(4_219_030n); // -4.21903 (10 bps)
    expect(c.net).toBe(68_084_570n); //          +68.08 estimated in the fork log
  });

  it("keeps the identities exact", () => {
    const c = computeCosts(scenario1);
    expect(c.midEdge - c.lpFeeBuy - c.lpFeeSell - c.priceImpact).toBe(c.gross);
    expect(c.gross - c.gasBuy - c.gasSell - c.rebalanceReserve).toBe(c.net);
  });

  it("fork scenario 2: positive gross, negative net", () => {
    const c = computeCosts({
      ...scenario1,
      quoteIn: 186_330_000n, // 186.33
      stockOut: 1_035_800_000_000_000_000n, // 1.0358
      quoteOut: 186_470_000n, // 186.47
      buyMidE8: 179_27999999n, // 179.27999999
      sellMidE8: 180_62999999n, // 180.62999999
    });
    expect(c.gross).toBe(140_000n); // +0.14 from the rounded legs (the log, unrounded: +0.13)
    expect(c.net).toBe(-72_730n); // -0.07 as in the fork log
  });

  it("adds the L1 data fee to each leg's gas cost", () => {
    const withL1: LegGas = { ...forkGas, l1FeeWei: 10_000_000_000_000n }; // 1e13 wei = 0.03 USD at 3,000 USD/ETH
    expect(legFeeQuote(withL1) - legFeeQuote(forkGas)).toBe(30_000n);
    const c = computeCosts({ ...scenario1, buyGas: withL1 });
    expect(c.gasBuy).toBe(43_200n);
    expect(c.net).toBe(computeCosts(scenario1).net - 30_000n);
  });

  it("uses each venue's own LP fee", () => {
    const c = computeCosts({ ...scenario1, buyLpFee: 500 }); // 0.05%
    expect(c.lpFeeBuy).toBe(2_109_515n);
  });

  it("rejects nonsense inputs", () => {
    expect(() => computeCosts({ ...scenario1, buyMidE8: 0n })).toThrow();
    expect(() => computeCosts({ ...scenario1, quoteIn: -1n })).toThrow();
  });
});

describe("minOutFromQuote", () => {
  it("applies the slippage allowance, rounding down", () => {
    expect(minOutFromQuote(10_000n * QUOTE, 50)).toBe(9_950n * QUOTE);
    expect(minOutFromQuote(85n * STOCK, 50)).toBe(84_575n * 10n ** 15n);
    expect(minOutFromQuote(199n, 50)).toBe(198n);
  });
});
