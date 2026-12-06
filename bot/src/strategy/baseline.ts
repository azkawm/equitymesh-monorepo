import { QUOTE_UNIT } from "../config/assets";
import { quoteExactInputLocal, zeroForOneFor, type PoolState } from "../math/swap";
import type { VenueSnapshot } from "../monitor/types";
import { noAction, type Proposal, type Strategy, type StrategyInput } from "./types";

/**
 * baseline-v1: the deterministic strategy proven in the fork tests (ForkArbBase._strategy).
 * Buy on the cheapest active venue, sell on the richest, at the size that maximises gross
 * profit. Ignores `context` on purpose: it is the benchmark the AI strategy must beat.
 */

export const BASELINE_ID = "baseline-v1";
export const MIN_SIZE = 10n * QUOTE_UNIT; // $10
const SEARCH_PRECISION = QUOTE_UNIT / 100n; // $0.01

const poolOf = (v: VenueSnapshot): PoolState => ({ sqrtPriceX96: v.sqrtPriceX96, liquidity: v.liquidity, lpFee: v.lpFee });

/** Local (model) gross profit for buying with `quoteIn` (quote tokens) on `buy` and selling the stock on `sell`. */
export function localGross(buy: VenueSnapshot, sell: VenueSnapshot, quoteIn: bigint): { stockOut: bigint; quoteOut: bigint; gross: bigint } {
  const stockOut = quoteExactInputLocal(poolOf(buy), zeroForOneFor(buy.stockIsCurrency0, true), quoteIn).amountOut;
  const quoteOut = quoteExactInputLocal(poolOf(sell), zeroForOneFor(sell.stockIsCurrency0, false), stockOut).amountOut;
  return { stockOut, quoteOut, gross: quoteOut - quoteIn };
}

const capOf = (limit: bigint) => (limit === 0n ? null : limit); // 0 = unlimited on the hook

/**
 * Ternary search for the size maximising local gross (concave in size), then shrunk so the
 * trade fits the hook limits on both venues and the bot's stock inventory on the sell venue.
 * Returns 0n when no size has a positive gross edge.
 */
export function optimalSizeLocal(buy: VenueSnapshot, sell: VenueSnapshot): bigint {
  let hi = buy.bot.quote;
  const buyQuoteCap = capOf(buy.hook.maxQuotePerSwap);
  if (buyQuoteCap !== null && buyQuoteCap < hi) hi = buyQuoteCap;
  let lo = MIN_SIZE;
  if (hi <= lo) return 0n;

  for (let i = 0; i < 200 && hi - lo > SEARCH_PRECISION; i++) {
    const m1 = lo + (hi - lo) / 3n;
    const m2 = hi - (hi - lo) / 3n;
    if (localGross(buy, sell, m1).gross < localGross(buy, sell, m2).gross) lo = m1;
    else hi = m2;
  }
  let size = (lo + hi) / 2n;
  if (localGross(buy, sell, size).gross <= 0n) return 0n;

  // Fit the stock side (output of the buy leg = input of the sell leg) and the sell leg's quote output.
  const stockCaps = [capOf(buy.hook.maxStockPerSwap), capOf(sell.hook.maxStockPerSwap), sell.bot.stock].filter(
    (c): c is bigint => c !== null,
  );
  const sellQuoteCap = capOf(sell.hook.maxQuotePerSwap);
  for (let i = 0; i < 20; i++) {
    const { stockOut, quoteOut } = localGross(buy, sell, size);
    const stockCap = stockCaps.length ? stockCaps.reduce((a, b) => (a < b ? a : b)) : null;
    if (stockCap !== null && stockOut > stockCap) {
      size = (size * ((stockCap * 99n) / 100n)) / stockOut;
    } else if (sellQuoteCap !== null && quoteOut > sellQuoteCap) {
      size = (size * ((sellQuoteCap * 99n) / 100n)) / quoteOut;
    } else break;
  }
  return size >= MIN_SIZE && localGross(buy, sell, size).gross > 0n ? size : 0n;
}

export const baselineStrategy: Strategy = {
  id: BASELINE_ID,
  async propose({ market, quote }: StrategyInput): Promise<Proposal> {
    if (market.cheapestChainId === null || market.richestChainId === null) {
      return noAction(BASELINE_ID, "INSUFFICIENT_ACTIVE_VENUES", `only ${market.activeChainIds.length} active venue(s)`);
    }
    const buy = market.venues.find((v) => v.chainId === market.cheapestChainId)!;
    const sell = market.venues.find((v) => v.chainId === market.richestChainId)!;
    const route = { buyChainId: buy.chainId, sellChainId: sell.chainId };

    const size = optimalSizeLocal(buy, sell);
    if (size === 0n) {
      return noAction(BASELINE_ID, "NO_GROSS_EDGE", `gap ${market.gapBps} bps does not cover LP fees at any size`, route);
    }

    // Confirm the chosen size with the live quoter (2 calls). The model only picked the size.
    const local = localGross(buy, sell, size);
    const stockOut = await quote(buy.chainId, true, size);
    const quoteOut = await quote(sell.chainId, false, stockOut);
    const gross = quoteOut - size;
    const diagnostics = {
      localStockOut: local.stockOut.toString(),
      quotedStockOut: stockOut.toString(),
      localQuoteOut: local.quoteOut.toString(),
      quotedQuoteOut: quoteOut.toString(),
    };
    if (gross <= 0n) {
      return noAction(BASELINE_ID, "NO_GROSS_EDGE", "quoted gross is not positive at the chosen size", {
        ...route,
        quoteIn: size,
        expectedStockOut: stockOut,
        expectedQuoteOut: quoteOut,
        expectedGross: gross,
        diagnostics,
      });
    }
    return {
      strategyId: BASELINE_ID,
      action: "ARBITRAGE",
      reasonCode: "PROPOSED",
      ...route,
      quoteIn: size,
      expectedStockOut: stockOut,
      expectedQuoteOut: quoteOut,
      expectedGross: gross,
      waitUntil: null,
      rationale: "buy cheapest, sell richest; size maximises quoted gross",
      confidence: null,
      contextUsed: [],
      diagnostics,
    };
  },
};
