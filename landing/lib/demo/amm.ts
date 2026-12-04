// Constant-product AMM math for the illustrative demo. Every figure shown on the
// page is derived here from the pool inputs; nothing is hardcoded copy.

export type Pool = {
  stock: number; // stock token reserve
  quote: number; // mUSDT reserve
};

export type TradeInputs = {
  buyPool: Pool;
  sellPool: Pool;
  feeRate: number; // per pool, e.g. 0.003
  quantity: number; // stock tokens per leg
  fixedCosts: number; // mUSDT, everything outside the pools
  reference: number; // reference price, mUSDT per token
};

export const spot = (p: Pool) => p.quote / p.stock;

/** Midpoint spread in percent: |a - b| / ((a + b) / 2) * 100 */
export const spread = (a: number, b: number) => (Math.abs(a - b) / ((a + b) / 2)) * 100;

/** mUSDT needed to take `q` tokens out of the pool, fee charged on the input. */
export const quoteInForExactOut = (p: Pool, q: number, fee: number) => (p.quote * q) / ((p.stock - q) * (1 - fee));

/** mUSDT received for selling `q` tokens into the pool, fee charged on the input. */
export const quoteOutForExactIn = (p: Pool, q: number, fee: number) => {
  const g = 1 - fee;
  return (p.quote * g * q) / (p.stock + g * q);
};

export type TradeResult = {
  buyCost: number;
  sellRevenue: number;
  spotEdge: number; // (sell spot - buy spot) * q, before any impact or fee
  priceImpact: number;
  lpFees: number;
  gross: number; // sellRevenue - buyCost
  fixedCosts: number;
  net: number;
  spreadBefore: number;
  spreadAfter: number;
  buySpotBefore: number;
  sellSpotBefore: number;
  buySpotAfter: number;
  sellSpotAfter: number;
  buyPoolAfter: Pool;
  sellPoolAfter: Pool;
};

export function simulateArbitrage(t: TradeInputs): TradeResult {
  const { buyPool, sellPool, feeRate: fee, quantity: q } = t;

  const buyCost = quoteInForExactOut(buyPool, q, fee);
  const sellRevenue = quoteOutForExactIn(sellPool, q, fee);

  // Same legs with a zero fee isolate price impact from LP fees.
  const buyNoFee = quoteInForExactOut(buyPool, q, 0);
  const sellNoFee = quoteOutForExactIn(sellPool, q, 0);

  const buySpotBefore = spot(buyPool);
  const sellSpotBefore = spot(sellPool);
  const spotEdge = (sellSpotBefore - buySpotBefore) * q;
  const priceImpact = buyNoFee - buySpotBefore * q + (sellSpotBefore * q - sellNoFee);
  const lpFees = buyCost - buyNoFee + (sellNoFee - sellRevenue);
  const gross = sellRevenue - buyCost;

  const buyPoolAfter = { stock: buyPool.stock - q, quote: buyPool.quote + buyCost };
  const sellPoolAfter = { stock: sellPool.stock + q, quote: sellPool.quote - sellRevenue };

  return {
    buyCost,
    sellRevenue,
    spotEdge,
    priceImpact,
    lpFees,
    gross,
    fixedCosts: t.fixedCosts,
    net: gross - t.fixedCosts,
    spreadBefore: spread(buySpotBefore, sellSpotBefore),
    spreadAfter: spread(spot(buyPoolAfter), spot(sellPoolAfter)),
    buySpotBefore,
    sellSpotBefore,
    buySpotAfter: spot(buyPoolAfter),
    sellSpotAfter: spot(sellPoolAfter),
    buyPoolAfter,
    sellPoolAfter,
  };
}

export const usd = (n: number, digits = 2) =>
  `${n < 0 ? "−" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;

export const signedUsd = (n: number) => `${n >= 0 ? "+" : "−"}${usd(Math.abs(n))}`;

export const pct = (n: number, digits = 2) => `${n.toFixed(digits)}%`;

/** Spread after a trade can be tiny; never round it to a "perfect" 0.00%. */
export const pctFloor = (n: number) => (n > 0 && n < 0.01 ? "<0.01%" : pct(n));
