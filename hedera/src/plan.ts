import { mulDiv, scaleFor, sqrtPriceX96FromPriceE8 } from "@equitymesh/core/price";

/**
 * Pure numbers for the Hedera deployment: token amounts, pool price, fees. Mirrors
 * contracts/script/DeployEquityMesh.s.sol so the Hedera venue looks like the EVM ones.
 */

export const QUOTE_DECIMALS = 6;
export const STOCK_DECIMALS = 8; // HTS stock tokens
export const QUOTE_UNIT = 10n ** BigInt(QUOTE_DECIMALS);
export const STOCK_UNIT = 10n ** BigInt(STOCK_DECIMALS);

export const LP_FEE = 3000; // 0.30%, SaucerSwap V2 fee tier
export const TICK_SPACING = 60;
/** full range for tick spacing 60 (TickMath MIN_TICK -887272 rounded towards zero) */
export const MIN_TICK = -887220;
export const MAX_TICK = 887220;

export const POOL_DEPTH_QUOTE = 500_000n * QUOTE_UNIT; // $500k per side
export const INVENTORY_QUOTE = 100_000n * QUOTE_UNIT; // per wallet (bot, noise trader)
export const INVENTORY_STOCK_VALUE = 100_000n * QUOTE_UNIT;
export const MAX_QUOTE_PER_SWAP = 25_000n * QUOTE_UNIT;

/** HTS initial supplies (to the deployer, the treasury). The supply key stays with the deployer. */
export const QUOTE_INITIAL_SUPPLY = 10_000_000n * QUOTE_UNIT;
export const STOCK_INITIAL_SUPPLY_VALUE = 2_000_000n * QUOTE_UNIT; // $2M worth at the start price

/** Hedera relay: native values are in weibars (18 decimals); the network works in tinybars (8). */
export const WEIBAR_PER_TINYBAR = 10n ** 10n;
export const TINYBAR_PER_HBAR = 10n ** 8n;

export interface ExchangeRate {
  cent_equivalent: number;
  hbar_equivalent: number;
}

/** USD per HBAR with 8 decimals, e.g. 0.0475 USD = 4_752_833. */
export function hbarPriceE8(rate: ExchangeRate): bigint {
  return (BigInt(rate.cent_equivalent) * 10n ** 8n) / (BigInt(rate.hbar_equivalent) * 100n);
}

/** SaucerSwap fees are quoted in tinycents (1e-8 US cents); rounded up to whole tinybars. */
export function tinycentsToTinybars(tinycents: bigint, rate: ExchangeRate): bigint {
  const num = tinycents * BigInt(rate.hbar_equivalent);
  const den = BigInt(rate.cent_equivalent);
  return num / den + (num % den === 0n ? 0n : 1n);
}

/** msg.value for a fee, with a buffer for exchange-rate moves; excess is returned by refundETH. */
export function feeValueWeibar(tinycents: bigint, rate: ExchangeRate, bufferBps = 500n): bigint {
  const tinybars = tinycentsToTinybars(tinycents, rate);
  return ((tinybars * (10_000n + bufferBps)) / 10_000n + 1n) * WEIBAR_PER_TINYBAR;
}

export const formatHbar = (tinybars: bigint) => `${(Number(tinybars) / 1e8).toFixed(2)} HBAR`;
export const weibarToTinybar = (w: bigint) => w / WEIBAR_PER_TINYBAR;

/** "181.25" -> 18125000000 */
export function parseUsdE8(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(text.trim());
  if (!m) throw new Error(`not a USD price: "${text}" (e.g. 181.25)`);
  return BigInt(m[1]!) * 10n ** 8n + BigInt((m[2] ?? "").padEnd(8, "0"));
}

/** quote raw -> stock raw (8 decimals) at priceE8 */
export function stockForQuote(quoteRaw: bigint, priceE8: bigint): bigint {
  return mulDiv(quoteRaw, scaleFor(STOCK_DECIMALS), priceE8);
}

export interface Amounts {
  priceE8: bigint;
  poolQuote: bigint;
  poolStock: bigint;
  inventoryQuote: bigint;
  inventoryStock: bigint;
  stockInitialSupply: bigint;
  maxQuotePerSwap: bigint;
  /** the same $25k at the start price +10%, like the hook's stock-side limit on the EVM chains */
  maxStockPerSwap: bigint;
}

export function amountsFor(priceE8: bigint): Amounts {
  if (priceE8 <= 0n) throw new Error("price must be positive");
  const poolStock = stockForQuote(POOL_DEPTH_QUOTE, priceE8);
  const inventoryStock = stockForQuote(INVENTORY_STOCK_VALUE, priceE8);
  const stockInitialSupply = stockForQuote(STOCK_INITIAL_SUPPLY_VALUE, priceE8);
  if (stockInitialSupply < poolStock + 2n * inventoryStock) throw new Error("stock supply too small");
  if (QUOTE_INITIAL_SUPPLY < POOL_DEPTH_QUOTE + 2n * INVENTORY_QUOTE) throw new Error("quote supply too small");
  return {
    priceE8,
    poolQuote: POOL_DEPTH_QUOTE,
    poolStock,
    inventoryQuote: INVENTORY_QUOTE,
    inventoryStock,
    stockInitialSupply,
    maxQuotePerSwap: MAX_QUOTE_PER_SWAP,
    maxStockPerSwap: (stockForQuote(MAX_QUOTE_PER_SWAP, priceE8) * 11n) / 10n,
  };
}

export interface PoolOrder {
  token0: `0x${string}`;
  token1: `0x${string}`;
  stockIsCurrency0: boolean;
}

export function poolOrder(quote: `0x${string}`, stock: `0x${string}`): PoolOrder {
  const stockIsCurrency0 = stock.toLowerCase() < quote.toLowerCase();
  return stockIsCurrency0 ? { token0: stock, token1: quote, stockIsCurrency0 } : { token0: quote, token1: stock, stockIsCurrency0 };
}

/** Starting sqrtPriceX96 for the SaucerSwap pool (8-decimal stock, 6-decimal quote). */
export function startSqrtPriceX96(priceE8: bigint, stockIsCurrency0: boolean): bigint {
  return sqrtPriceX96FromPriceE8(priceE8, stockIsCurrency0, STOCK_DECIMALS);
}

/** amount0 / amount1 desired for the full-range mint. */
export function mintAmounts(a: Amounts, stockIsCurrency0: boolean): { amount0: bigint; amount1: bigint } {
  return stockIsCurrency0 ? { amount0: a.poolStock, amount1: a.poolQuote } : { amount0: a.poolQuote, amount1: a.poolStock };
}
