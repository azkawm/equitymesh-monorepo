import { QUOTE_UNIT, STOCK_UNIT } from "../src/config/assets";
import { mulDiv, SCALE, sqrt, sqrtPriceX96FromPriceE8 } from "../src/math/price";
import { quoteExactInputLocal, zeroForOneFor } from "../src/math/swap";
import { pickRoute } from "../src/monitor/monitor";
import type { MarketSnapshot, VenueSnapshot } from "../src/monitor/types";
import type { QuoteFn } from "../src/strategy/types";

/** 1 USD (mUSDT, 6 decimals) and 1 stock token in raw units. */
export const QUOTE = QUOTE_UNIT;
export const STOCK = STOCK_UNIT;
/** Reference prices as in the fork tests: stock (mNVDA) 180 USD, ETH 3,000 USD (8 decimals). */
export const ORACLE_E8 = 180_00000000n;
export const ETH_E8 = 3_000_00000000n;

/**
 * A venue as the fork tests and DeployEquityMesh build it: $500k mUSDT full-range pool at
 * `priceE8`, L = sqrt(quote * stock), stock = currency0, hook caps $25k mUSDT / 153 stock,
 * bot with $100k mUSDT + 600 stock.
 */
export function venue(chainId: number, priceE8: bigint, overrides: Partial<VenueSnapshot> = {}): VenueSnapshot {
  const quoteDepth = 500_000n * QUOTE;
  const stockDepth = mulDiv(quoteDepth, SCALE, priceE8);
  return {
    chainId,
    name: chainId === 84532 ? "Base Sepolia" : chainId === 1301 ? "Unichain Sepolia" : `chain ${chainId}`,
    blockNumber: 1n,
    blockTimestamp: 1_000_000n,
    poolId: "0x00",
    stockIsCurrency0: true,
    sqrtPriceX96: sqrtPriceX96FromPriceE8(priceE8, true),
    tick: 0,
    lpFee: 3000,
    midPriceE8: priceE8,
    liquidity: sqrt(quoteDepth * stockDepth),
    oracle: { stockPriceE8: ORACLE_E8, ethPriceE8: ETH_E8, updatedAt: 1_000_000n, ageSec: 0, source: "onchain" },
    deviationBps: Number(((priceE8 - ORACLE_E8) * 10_000n) / ORACLE_E8),
    hook: { paused: false, maxQuotePerSwap: 25_000n * QUOTE, maxStockPerSwap: 153n * STOCK },
    stock: { uiMultiplier: STOCK, pendingUiMultiplier: null, pendingEffectiveAt: null },
    gas: { gasPriceWei: 20_000_000n, l1FeeWeiPerSwap: 0n, swapGasUnits: 160_000n },
    bot: { quote: 100_000n * QUOTE, stock: 600n * STOCK, eth: 2n * 10n ** 16n },
    ...overrides,
  };
}

export function market(venues: VenueSnapshot[], ticker = "NVDA"): MarketSnapshot {
  const active = venues.filter((v) => !v.hook.paused);
  const route = pickRoute(active);
  return {
    ticker,
    stockSymbol: `m${ticker}`,
    takenAt: new Date(0),
    oracle: venues[0]?.oracle ?? null,
    venues,
    activeChainIds: active.map((v) => v.chainId),
    cheapestChainId: route?.cheapest.chainId ?? null,
    richestChainId: route?.richest.chainId ?? null,
    gapBps: route ? Number(((route.richest.midPriceE8 - route.cheapest.midPriceE8) * 10_000n) / route.cheapest.midPriceE8) : null,
    errors: [],
    priceError: null,
    readMs: 0,
  };
}

/** Fake V4Quoter backed by the local model (what a full-range pool would return). */
export function localQuoter(m: MarketSnapshot, calls: { n: number } = { n: 0 }): QuoteFn {
  return async (chainId, quoteToStock, amountIn) => {
    calls.n++;
    const v = m.venues.find((x) => x.chainId === chainId)!;
    const pool = { sqrtPriceX96: v.sqrtPriceX96, liquidity: v.liquidity, lpFee: v.lpFee };
    return quoteExactInputLocal(pool, zeroForOneFor(v.stockIsCurrency0, quoteToStock), amountIn).amountOut;
  };
}

/** Fork scenario prices (deviation from the 180 USD reference): 1 = -2% / +2%, 2 = -0.40% / +0.35%, 3 = -0.20% / +0.20%. */
export const SCENARIO_1 = { base: 176_40000000n, uni: 183_60000000n } as const;
export const SCENARIO_2 = { base: 179_28000000n, uni: 180_63000000n } as const;
export const SCENARIO_3 = { base: 179_64000000n, uni: 180_36000000n } as const;

export const ASSETS = { quoteSymbol: "mUSDT", quoteDecimals: 6, stocks: [{ ticker: "NVDA", symbol: "mNVDA", decimals: 18 }] };
