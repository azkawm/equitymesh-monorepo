import { mulDiv, mulDivUp, Q96 } from "./price";

/**
 * Local exact-input swap model for a Uniswap v4 pool, ported from v4-core SqrtPriceMath /
 * SwapMath (one computeSwapStep that does not reach the price limit).
 *
 * Exact for a pool whose active liquidity is constant over the move (our pools: one
 * full-range position). If someone adds a position with a narrower range, this becomes an
 * approximation. That is why it is only used to SEARCH for a size: every number that drives
 * a decision is re-quoted with the on-chain V4Quoter.
 */

const FEE_DENOMINATOR = 1_000_000n;

export interface PoolState {
  sqrtPriceX96: bigint;
  liquidity: bigint;
  lpFee: number; // v4 fee units (3000 = 0.30%)
}

function divUp(a: bigint, b: bigint): bigint {
  return a / b + (a % b === 0n ? 0n : 1n);
}

/** SqrtPriceMath.getNextSqrtPriceFromAmount0RoundingUp (add = true). */
export function nextSqrtPriceFromAmount0(sqrtPriceX96: bigint, liquidity: bigint, amount: bigint): bigint {
  if (amount === 0n) return sqrtPriceX96;
  const numerator1 = liquidity << 96n;
  return mulDivUp(numerator1, sqrtPriceX96, numerator1 + amount * sqrtPriceX96);
}

/** SqrtPriceMath.getNextSqrtPriceFromAmount1RoundingDown (add = true). */
export function nextSqrtPriceFromAmount1(sqrtPriceX96: bigint, liquidity: bigint, amount: bigint): bigint {
  return sqrtPriceX96 + (amount << 96n) / liquidity;
}

/** SqrtPriceMath.getAmount0Delta. */
export function amount0Delta(sqrtA: bigint, sqrtB: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const [a, b] = sqrtA < sqrtB ? [sqrtA, sqrtB] : [sqrtB, sqrtA];
  const numerator1 = liquidity << 96n;
  const numerator2 = b - a;
  return roundUp ? divUp(mulDivUp(numerator1, numerator2, b), a) : mulDiv(numerator1, numerator2, b) / a;
}

/** SqrtPriceMath.getAmount1Delta. */
export function amount1Delta(sqrtA: bigint, sqrtB: bigint, liquidity: bigint, roundUp: boolean): bigint {
  const [a, b] = sqrtA < sqrtB ? [sqrtA, sqrtB] : [sqrtB, sqrtA];
  return roundUp ? mulDivUp(liquidity, b - a, Q96) : mulDiv(liquidity, b - a, Q96);
}

/** Output of an exact-input swap and the resulting sqrt price. */
export function quoteExactInputLocal(
  pool: PoolState,
  zeroForOne: boolean,
  amountIn: bigint,
): { amountOut: bigint; sqrtPriceAfter: bigint } {
  if (amountIn <= 0n || pool.liquidity === 0n) return { amountOut: 0n, sqrtPriceAfter: pool.sqrtPriceX96 };
  // v4 SwapMath: the LP fee is taken from the input before moving the price.
  const lessFee = mulDiv(amountIn, FEE_DENOMINATOR - BigInt(pool.lpFee), FEE_DENOMINATOR);
  const next = zeroForOne
    ? nextSqrtPriceFromAmount0(pool.sqrtPriceX96, pool.liquidity, lessFee)
    : nextSqrtPriceFromAmount1(pool.sqrtPriceX96, pool.liquidity, lessFee);
  const amountOut = zeroForOne
    ? amount1Delta(next, pool.sqrtPriceX96, pool.liquidity, false)
    : amount0Delta(pool.sqrtPriceX96, next, pool.liquidity, false);
  return { amountOut, sqrtPriceAfter: next };
}

/** Swap direction for a quote->stock (buy) or stock->quote (sell) trade. Input token is currency0 <=> zeroForOne. */
export function zeroForOneFor(stockIsCurrency0: boolean, quoteToStock: boolean): boolean {
  return quoteToStock ? !stockIsCurrency0 : stockIsCurrency0;
}
