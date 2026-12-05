import { sqrtPriceX96FromPriceE8 } from "@equitymesh/core/price";
import { mulDivUp } from "../math/price";
import { amount0Delta, amount1Delta, quoteExactInputLocal } from "../math/swap";

/**
 * Noise trader sizing (pure, no I/O). A push moves ONE pool to `reference * (1 +/- push)`, where the
 * reference is the price the bot also uses (the feed's price API). Targets are always relative to the
 * reference, never to the current pool price, so the noise cannot walk a pool away: every pool stays
 * within the push band around the reference, and the bot (LIVE) trades the gaps back between chains.
 *
 * The input is computed exactly from the pool's liquidity (one full-range position, like
 * script/PriceShock.s.sol), grossed up for the LP fee, then capped by the hook's per-swap limits
 * and the noise wallet's inventory. The caller re-quotes the size on-chain before sending.
 */

const FEE_DENOMINATOR = 1_000_000n;

export interface NoisePool {
  sqrtPriceX96: bigint;
  liquidity: bigint;
  /** v4 fee units (3000 = 0.30%) */
  lpFee: number;
  stockIsCurrency0: boolean;
  /** hook per-swap limits, 0 = unlimited */
  maxQuotePerSwap: bigint;
  maxStockPerSwap: bigint;
}

export interface NoiseInventory {
  quote: bigint;
  stock: bigint;
}

export type NoisePlan =
  | {
      action: "SWAP";
      /** signed push applied to the reference, in bps */
      pushBps: number;
      targetE8: bigint;
      zeroForOne: boolean;
      /** true = sells stock for quote (pushes the price down) */
      stockIn: boolean;
      amountIn: bigint;
      /** local model output, for logs and the min-out sanity check */
      expectedOut: bigint;
      /** the hook or output limit shrank the swap: the pool stops short of the target */
      capped: boolean;
    }
  | { action: "SKIP"; reason: "TOO_CLOSE" | "LOW_INVENTORY" | "NO_LIQUIDITY"; detail: string };

/** A push smaller than this (pool already near the target) is not worth a transaction. */
export const MIN_MOVE_BPS = 50;

const capOf = (limit: bigint) => (limit === 0n ? null : limit);

/** Exact input that moves the pool's sqrt price to `targetSqrt`, LP fee included. */
export function inputToReach(pool: NoisePool, targetSqrt: bigint): { zeroForOne: boolean; amountIn: bigint } {
  const zeroForOne = targetSqrt < pool.sqrtPriceX96; // selling currency0 lowers sqrtP
  const needed = zeroForOne
    ? amount0Delta(targetSqrt, pool.sqrtPriceX96, pool.liquidity, true)
    : amount1Delta(pool.sqrtPriceX96, targetSqrt, pool.liquidity, true);
  return { zeroForOne, amountIn: mulDivUp(needed, FEE_DENOMINATOR, FEE_DENOMINATOR - BigInt(pool.lpFee)) };
}

/** One push of `pushBps` (signed) away from `referenceE8`. */
export function planPush(pool: NoisePool, inventory: NoiseInventory, referenceE8: bigint, pushBps: number, currentE8: bigint): NoisePlan {
  if (pool.liquidity === 0n) return { action: "SKIP", reason: "NO_LIQUIDITY", detail: "pool has no active liquidity" };
  const targetE8 = (referenceE8 * BigInt(10_000 + pushBps)) / 10_000n;

  const moveBps = Number(((targetE8 - currentE8) * 10_000n) / currentE8);
  if (Math.abs(moveBps) < MIN_MOVE_BPS) {
    return { action: "SKIP", reason: "TOO_CLOSE", detail: `pool is already ${moveBps} bps from the target` };
  }

  const targetSqrt = sqrtPriceX96FromPriceE8(targetE8, pool.stockIsCurrency0);
  const { zeroForOne, amountIn: needed } = inputToReach(pool, targetSqrt);
  const stockIn = zeroForOne === pool.stockIsCurrency0;

  let amountIn = needed;
  let capped = false;
  const inCap = capOf(stockIn ? pool.maxStockPerSwap : pool.maxQuotePerSwap);
  if (inCap !== null && amountIn > inCap) {
    amountIn = (inCap * 99n) / 100n;
    capped = true;
  }
  const local = (amount: bigint) => quoteExactInputLocal(pool, zeroForOne, amount).amountOut;
  let expectedOut = local(amountIn);
  const outCap = capOf(stockIn ? pool.maxQuotePerSwap : pool.maxStockPerSwap);
  if (outCap !== null && expectedOut > outCap) {
    amountIn = (amountIn * ((outCap * 99n) / 100n)) / expectedOut;
    expectedOut = local(amountIn);
    capped = true;
  }

  const balance = stockIn ? inventory.stock : inventory.quote;
  if (balance < amountIn) {
    return {
      action: "SKIP",
      reason: "LOW_INVENTORY",
      detail: `needs ${amountIn} ${stockIn ? "stock" : "quote"} units, wallet has ${balance}`,
    };
  }
  return { action: "SWAP", pushBps, targetE8, zeroForOne, stockIn, amountIn, expectedOut, capped };
}

/**
 * Tries the drawn direction first, then the opposite one (wallet short of that token, or the pool
 * already sits at that side). Keeps the wallet's inventory from draining one way over many days.
 */
export function planNoise(pool: NoisePool, inventory: NoiseInventory, referenceE8: bigint, pushBps: number, currentE8: bigint): NoisePlan {
  const first = planPush(pool, inventory, referenceE8, pushBps, currentE8);
  if (first.action === "SWAP" || first.reason === "NO_LIQUIDITY") return first;
  const second = planPush(pool, inventory, referenceE8, -pushBps, currentE8);
  return second.action === "SWAP" ? second : first;
}

/** Random integer in [min, max] (inclusive). `rand` returns [0, 1). */
export function randomInt(min: number, max: number, rand: () => number = Math.random): number {
  return min + Math.floor(rand() * (max - min + 1));
}

/** Random signed push in [min, max] bps, either direction. */
export function randomPushBps(minBps: number, maxBps: number, rand: () => number = Math.random): number {
  const size = randomInt(minBps, maxBps, rand);
  return rand() < 0.5 ? -size : size;
}
