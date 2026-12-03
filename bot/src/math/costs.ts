import { mulDiv, stockToQuote, weiToQuote } from "./price";

/**
 * Cost model: exact bigint port of ForkArbBase._costs (contracts/test/fork/ForkArbBase.sol),
 * extended with the OP-stack L1 data fee. All amounts except stockOut are quote-token raw units
 * (mUSDT, 6 decimals).
 *
 *   mid-price edge - LP fee (buy) - LP fee (sell) - price impact = GROSS
 *   GROSS - gas (buy) - gas (sell) - rebalance reserve             = NET
 *
 * Price impact is the residual, so the identity above always holds exactly.
 */

/** Uniswap v4 fee units: 1_000_000 = 100%, so 3000 = 0.30%. */
const FEE_DENOMINATOR = 1_000_000n;

export interface LegGas {
  gasUnits: bigint;
  gasPriceWei: bigint;
  /** OP-stack L1 data fee for this transaction; 0 if unknown. */
  l1FeeWei: bigint;
  /** ETH price in the quote currency (8 decimals) from the leg's chain oracle. */
  ethPriceE8: bigint;
}

export interface CostInputs {
  quoteIn: bigint; // buy leg input (quote)
  stockOut: bigint; // buy leg output = sell leg input (stock)
  quoteOut: bigint; // sell leg output (quote)
  buyMidE8: bigint; // pre-trade mid price on the buy venue
  sellMidE8: bigint; // pre-trade mid price on the sell venue
  buyLpFee: number; // v4 fee units
  sellLpFee: number;
  buyGas: LegGas;
  sellGas: LegGas;
  rebalanceReserveBps: number;
}

export interface Costs {
  quoteIn: bigint;
  stockOut: bigint;
  quoteOut: bigint;
  midEdge: bigint; // profit if both legs filled at pre-trade mid with zero fees
  lpFeeBuy: bigint;
  lpFeeSell: bigint;
  priceImpact: bigint; // residual; positive = cost
  gross: bigint; // quoteOut - quoteIn
  gasUnitsBuy: bigint;
  gasUnitsSell: bigint;
  gasBuy: bigint; // L2 execution + L1 data fee
  gasSell: bigint;
  rebalanceReserve: bigint;
  net: bigint;
}

/** Total fee for one transaction in wei: L2 execution gas + L1 data fee. */
export function legFeeWei(g: LegGas): bigint {
  return g.gasUnits * g.gasPriceWei + g.l1FeeWei;
}

export function legFeeQuote(g: LegGas): bigint {
  return weiToQuote(legFeeWei(g), g.ethPriceE8);
}

export function computeCosts(i: CostInputs): Costs {
  if (i.buyMidE8 <= 0n || i.sellMidE8 <= 0n) throw new RangeError("mid prices must be positive");
  if (i.quoteIn < 0n || i.stockOut < 0n || i.quoteOut < 0n) throw new RangeError("amounts must be non-negative");

  const midEdge = mulDiv(i.quoteIn, i.sellMidE8, i.buyMidE8) - i.quoteIn;
  const lpFeeBuy = mulDiv(i.quoteIn, BigInt(i.buyLpFee), FEE_DENOMINATOR);
  const lpFeeSell = stockToQuote(mulDiv(i.stockOut, BigInt(i.sellLpFee), FEE_DENOMINATOR), i.sellMidE8);
  const gross = i.quoteOut - i.quoteIn;
  const priceImpact = midEdge - lpFeeBuy - lpFeeSell - gross;

  const gasBuy = legFeeQuote(i.buyGas);
  const gasSell = legFeeQuote(i.sellGas);
  const rebalanceReserve = mulDiv(i.quoteIn, BigInt(i.rebalanceReserveBps), 10_000n);
  const net = gross - gasBuy - gasSell - rebalanceReserve;

  return {
    quoteIn: i.quoteIn,
    stockOut: i.stockOut,
    quoteOut: i.quoteOut,
    midEdge,
    lpFeeBuy,
    lpFeeSell,
    priceImpact,
    gross,
    gasUnitsBuy: i.buyGas.gasUnits,
    gasUnitsSell: i.sellGas.gasUnits,
    gasBuy,
    gasSell,
    rebalanceReserve,
    net,
  };
}

/** min-out for a leg: quoted amount minus the slippage allowance (rounded down). */
export function minOutFromQuote(quoted: bigint, maxSlippageBps: number): bigint {
  return mulDiv(quoted, BigInt(10_000 - maxSlippageBps), 10_000n);
}
