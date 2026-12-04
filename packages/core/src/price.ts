import { PRICE_DECIMALS, QUOTE_DECIMALS, STOCK_DECIMALS } from "./units";

/**
 * Price math for the stock (18 decimals) / quote token (6 decimals) pools, e.g. mNVDA / mUSDT.
 * Exact bigint ports of contracts/script/utils/PriceMath.sol. Division truncates toward
 * zero, exactly like Solidity, so results match the contracts and fork tests bit for bit.
 *
 * priceE8 = quote currency per 1 stock token with 8 decimals (oracle format), e.g. 181.25 USD = 18125000000.
 * Raw pool ratio quoteRaw / stockRaw = priceE8 / SCALE, SCALE = 10^(stock + price - quote decimals).
 */

export const Q96 = 2n ** 96n;
/** quoteRaw / stockRaw = priceE8 / SCALE (1e20 for 18 / 8 / 6 decimals). */
export const SCALE = 10n ** BigInt(STOCK_DECIMALS + PRICE_DECIMALS - QUOTE_DECIMALS);
/** SCALE for a stock token with `stockDecimals` (1e10 for Hedera's 8-decimal HTS stocks). */
export function scaleFor(stockDecimals: number = STOCK_DECIMALS): bigint {
  return 10n ** BigInt(stockDecimals + PRICE_DECIMALS - QUOTE_DECIMALS);
}

/**
 * The bot works in "canonical" stock units (STOCK_DECIMALS = 18) on every venue. A venue whose stock
 * token has fewer decimals (Hedera HTS: 8) converts at its boundary. Native -> canonical is exact;
 * canonical -> native truncates (at most 1e-8 token of dust for 8 decimals).
 */
export function toCanonicalStock(native: bigint, stockDecimals: number): bigint {
  if (stockDecimals > STOCK_DECIMALS) throw new RangeError(`stock decimals ${stockDecimals} > ${STOCK_DECIMALS}`);
  return native * 10n ** BigInt(STOCK_DECIMALS - stockDecimals);
}

export function fromCanonicalStock(canonical: bigint, stockDecimals: number): bigint {
  if (stockDecimals > STOCK_DECIMALS) throw new RangeError(`stock decimals ${stockDecimals} > ${STOCK_DECIMALS}`);
  return canonical / 10n ** BigInt(STOCK_DECIMALS - stockDecimals);
}

/** wei -> quote raw: wei * priceE8 / WEI_SCALE (ETH has 18 decimals). */
const WEI_SCALE = 10n ** BigInt(18 + PRICE_DECIMALS - QUOTE_DECIMALS);

export function mulDiv(a: bigint, b: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError("mulDiv: division by zero");
  return (a * b) / denominator;
}

export function mulDivUp(a: bigint, b: bigint, denominator: bigint): bigint {
  if (denominator === 0n) throw new RangeError("mulDivUp: division by zero");
  const product = a * b;
  return product / denominator + (product % denominator === 0n ? 0n : 1n);
}

/** Integer square root (floor), Newton's method. */
export function sqrt(n: bigint): bigint {
  if (n < 0n) throw new RangeError("sqrt of negative");
  if (n < 2n) return n;
  let x = n;
  let y = (x + 1n) / 2n;
  while (y < x) {
    x = y;
    y = (x + n / x) / 2n;
  }
  return x;
}

/** Pool sqrtPriceX96 -> quote per stock token (8 decimals). Port of PriceMath.priceE8. */
export function priceE8FromSqrtPriceX96(sqrtPriceX96: bigint, stockIsCurrency0: boolean, stockDecimals: number = STOCK_DECIMALS): bigint {
  if (sqrtPriceX96 <= 0n) throw new RangeError("sqrtPriceX96 must be positive");
  const scale = scaleFor(stockDecimals);
  if (stockIsCurrency0) return mulDiv(mulDiv(sqrtPriceX96, sqrtPriceX96, Q96), scale, Q96);
  return mulDiv(mulDiv(Q96, Q96, sqrtPriceX96), scale, sqrtPriceX96);
}

/** Quote per stock token (8 decimals) -> sqrtPriceX96, rounded up. Port of PriceMath.sqrtPriceX96. */
export function sqrtPriceX96FromPriceE8(priceE8: bigint, stockIsCurrency0: boolean, stockDecimals: number = STOCK_DECIMALS): bigint {
  if (priceE8 <= 0n) throw new RangeError("priceE8 must be positive");
  const scale = scaleFor(stockDecimals);
  const ratioX192 = stockIsCurrency0 ? mulDiv(priceE8, 2n ** 192n, scale) : mulDiv(scale, 2n ** 192n, priceE8);
  const root = sqrt(ratioX192);
  return root * root === ratioX192 ? root : root + 1n;
}

/** Signed basis points of `price` relative to `reference` (truncated like Solidity). */
export function deviationBps(price: bigint, reference: bigint): number {
  if (reference <= 0n) throw new RangeError("reference price must be positive");
  return Number(((price - reference) * 10_000n) / reference);
}

/** Gap from the cheapest to the richest mid price, in bps of the cheapest. */
export function gapBps(cheapE8: bigint, richE8: bigint): number {
  return deviationBps(richE8, cheapE8);
}

/** Stock raw amount -> quote raw amount at priceE8. Port of PriceMath.stockToQuote. */
export function stockToQuote(stockRaw: bigint, priceE8: bigint): bigint {
  return mulDiv(stockRaw, priceE8, SCALE);
}

/** Wei -> quote raw amount using an ETH price (quote per ETH) with 8 decimals. */
export function weiToQuote(wei: bigint, ethPriceE8: bigint): bigint {
  return mulDiv(wei, ethPriceE8, WEI_SCALE);
}
