import {
  concatHex,
  decodeAbiParameters,
  numberToHex,
  parseEventLogs,
  type Address,
  type Hex,
  type PrivateKeyAccount,
  type TransactionReceipt,
} from "viem";
import { erc20Abi, oracleAbi, saucerRouterAbi, scaledUiAbi, v3PoolAbi } from "./abis";
import type { VenuePublicClient } from "./clients";
import type { SaucerVenueConfig } from "../config";
import { fromCanonicalStock, priceE8FromSqrtPriceX96, toCanonicalStock } from "@equitymesh/core/price";
import { STOCK_DECIMALS } from "../config/assets";
import { deviationBps } from "../math/price";
import type { OracleReading, VenueSnapshot } from "../monitor/types";

/**
 * SaucerSwap V2 venue (Hedera). SaucerSwap V2 is a Uniswap v3 fork: QuoterV2 / SwapRouter with
 * path-encoded routes, HTS tokens through their ERC-20 facade, no hook (pause and per-swap limits
 * come from the deployment file's venueLimits).
 *
 * Units: the rest of the bot works in STOCK_DECIMALS (18) stock units on every venue. Hedera's HTS
 * stock has fewer decimals (8), so this module converts at its boundary: balances, limits and
 * amounts out are scaled up; stock amounts in are scaled down (truncating at most 1e-8 token).
 * The pool state (sqrtPriceX96, liquidity) is reported as if the stock had 18 decimals too, so
 * the strategy's local swap model sizes trades correctly: 10^(18-8) is a perfect square (10^5^2),
 * so sqrtPrice and liquidity scale exactly.
 */

export interface SaucerVenueClients {
  venue: SaucerVenueConfig;
  publicClient: VenuePublicClient;
}

/** Hook-equivalent limits from the deployment file, in the bot's units. */
export function saucerLimits(venue: SaucerVenueConfig): { paused: boolean; maxQuotePerSwap: bigint; maxStockPerSwap: bigint } {
  const l = venue.deployment.venueLimits;
  return {
    paused: l.paused,
    maxQuotePerSwap: BigInt(l.maxQuotePerSwap),
    maxStockPerSwap: toCanonicalStock(BigInt(l.maxStockPerSwap), venue.deployment.stockDecimals),
  };
}

/** sqrt factor between native and canonical stock units: 10^((18 - decimals) / 2). */
export function sqrtUnitFactor(stockDecimals: number): bigint {
  const diff = STOCK_DECIMALS - stockDecimals;
  if (diff < 0 || diff % 2 !== 0) throw new Error(`stock decimals ${stockDecimals}: need an even difference to ${STOCK_DECIMALS}`);
  return 10n ** BigInt(diff / 2);
}

/** Pool state in canonical (18-decimal stock) units. */
export function canonicalPoolState(sqrtPriceX96: bigint, liquidity: bigint, stockDecimals: number, stockIsCurrency0: boolean) {
  const f = sqrtUnitFactor(stockDecimals);
  // price = token1/token0 in raw units; more raw stock units per token makes stock-per-quote larger
  return { sqrtPriceX96: stockIsCurrency0 ? sqrtPriceX96 / f : sqrtPriceX96 * f, liquidity: liquidity * f };
}

/** Single-hop path tokenIn | fee (3 bytes) | tokenOut. */
export function saucerPath(tokenIn: Address, fee: number, tokenOut: Address): Hex {
  return concatHex([tokenIn, numberToHex(fee, { size: 3 }), tokenOut]);
}

function pathFor(venue: SaucerVenueConfig, quoteToStock: boolean): Hex {
  const d = venue.deployment;
  return quoteToStock ? saucerPath(d.quoteToken, d.lpFee, d.stockToken) : saucerPath(d.stockToken, d.lpFee, d.quoteToken);
}

/** amountIn in the bot's units -> the token's raw units (stock: canonical -> native). */
function nativeIn(venue: SaucerVenueConfig, quoteToStock: boolean, amountIn: bigint): bigint {
  return quoteToStock ? amountIn : fromCanonicalStock(amountIn, venue.deployment.stockDecimals);
}

/** amountOut in the token's raw units -> the bot's units (stock: native -> canonical). */
function canonicalOut(venue: SaucerVenueConfig, quoteToStock: boolean, amountOut: bigint): bigint {
  return quoteToStock ? toCanonicalStock(amountOut, venue.deployment.stockDecimals) : amountOut;
}

/** slot0 decoded by hand: only the first two words (sqrtPriceX96, tick) are needed. */
async function readSlot0(client: VenuePublicClient, pool: Address): Promise<{ sqrtPriceX96: bigint; tick: number }> {
  const { data } = await client.call({ to: pool, data: "0x3850c7bd" });
  if (!data || data.length < 2 + 128) throw new Error("slot0: empty response");
  const [sqrtPriceX96, tick] = decodeAbiParameters([{ type: "uint160" }, { type: "int24" }], data.slice(0, 2 + 128) as Hex);
  return { sqrtPriceX96, tick };
}

type RoundData = readonly [bigint, bigint, bigint, bigint, bigint];

/** Reads one SaucerSwap venue. Calls are made one by one (no Multicall3 assumed on Hedera). */
export async function readSaucerVenue(vc: SaucerVenueClients, bot: Address): Promise<VenueSnapshot> {
  const { venue, publicClient: c } = vc;
  const d = venue.deployment;
  const block = await c.getBlock({ blockTag: "latest" });
  const [slot0, liquidity, stockRound, nativeRound, ui, newUi, effectiveAt, botQuote, botStock, gasPriceWei, botNative] =
    await Promise.all([
      readSlot0(c, d.pool),
      c.readContract({ address: d.pool, abi: v3PoolAbi, functionName: "liquidity" }),
      c.readContract({ address: d.stockOracle, abi: oracleAbi, functionName: "latestRoundData" }) as Promise<RoundData>,
      c.readContract({ address: d.ethOracle, abi: oracleAbi, functionName: "latestRoundData" }) as Promise<RoundData>,
      c.readContract({ address: d.uiCompanion, abi: scaledUiAbi, functionName: "uiMultiplier" }),
      c.readContract({ address: d.uiCompanion, abi: scaledUiAbi, functionName: "newUIMultiplier" }),
      c.readContract({ address: d.uiCompanion, abi: scaledUiAbi, functionName: "effectiveAt" }),
      c.readContract({ address: d.quoteToken, abi: erc20Abi, functionName: "balanceOf", args: [bot] }),
      c.readContract({ address: d.stockToken, abi: erc20Abi, functionName: "balanceOf", args: [bot] }),
      c.getGasPrice(),
      c.getBalance({ address: bot }),
    ]);

  const pool = canonicalPoolState(slot0.sqrtPriceX96, liquidity, d.stockDecimals, d.stockIsCurrency0);
  const midPriceE8 = priceE8FromSqrtPriceX96(slot0.sqrtPriceX96, d.stockIsCurrency0, d.stockDecimals);
  const [, stockAnswer, , stockUpdatedAt] = stockRound;
  const [, nativeAnswer] = nativeRound;
  if (stockAnswer <= 0n || nativeAnswer <= 0n) throw new Error("oracle returned a non-positive price");
  const oracle: OracleReading = {
    stockPriceE8: stockAnswer,
    // "eth" = the chain's native gas token: HBAR on Hedera (the relay reports balances and gas in 18 decimals)
    ethPriceE8: nativeAnswer,
    updatedAt: stockUpdatedAt,
    ageSec: Number(block.timestamp > stockUpdatedAt ? block.timestamp - stockUpdatedAt : 0n),
    source: "onchain",
  };
  const pending = effectiveAt > block.timestamp;

  return {
    chainId: venue.chainId,
    name: venue.name,
    blockNumber: block.number,
    blockTimestamp: block.timestamp,
    poolId: d.pool.toLowerCase() as Hex,
    stockIsCurrency0: d.stockIsCurrency0,
    sqrtPriceX96: pool.sqrtPriceX96,
    tick: slot0.tick,
    lpFee: d.lpFee,
    midPriceE8,
    liquidity: pool.liquidity,
    oracle,
    deviationBps: deviationBps(midPriceE8, oracle.stockPriceE8),
    hook: saucerLimits(venue),
    stock: { uiMultiplier: ui, pendingUiMultiplier: pending ? newUi : null, pendingEffectiveAt: pending ? effectiveAt : null },
    gas: { gasPriceWei, l1FeeWeiPerSwap: 0n, swapGasUnits: venue.swapGas },
    bot: { quote: botQuote, stock: toCanonicalStock(botStock, d.stockDecimals), eth: botNative },
  };
}

/** A quote only reads: the deadline just has to be in the future for the router's check. */
const QUOTE_DEADLINE_SEC = 600;

/**
 * Exact-input quote: the router swap itself, simulated (eth_call) from `trader`, with no minimum out.
 *
 * Not SaucerSwap's QuoterV2: on Hedera a contract must be associated with a token to receive it,
 * the quoter receives the output for an instant, and it is not associated with tokens SaucerSwap
 * has not listed (TOKEN_NOT_ASSOCIATED_TO_ACCOUNT for our mUSDT / stock). The router path sends the
 * output straight to the trader, who is associated. `trader` must hold `amountIn` and have approved
 * the router, which the bot has; a size above its balance fails, like the real swap would.
 */
export async function quoteSaucer(vc: SaucerVenueClients, trader: Address, quoteToStock: boolean, amountIn: bigint): Promise<bigint> {
  const { venue } = vc;
  const { result } = await vc.publicClient.simulateContract({
    account: trader,
    address: venue.deployment.saucerswap.swapRouter,
    abi: saucerRouterAbi,
    functionName: "exactInput",
    args: [
      {
        path: pathFor(venue, quoteToStock),
        recipient: trader,
        deadline: BigInt(Math.floor(Date.now() / 1000) + QUOTE_DEADLINE_SEC),
        amountIn: nativeIn(venue, quoteToStock, amountIn),
        amountOutMinimum: 0n,
      },
    ],
  });
  return canonicalOut(venue, quoteToStock, result);
}

/**
 * Simulates a router swap from the bot. Returns the request to send and the simulated amount out
 * (bot units). minAmountOut is converted down to native units (truncation loosens it by < 1 unit).
 */
export async function simulateSaucerSwap(
  vc: SaucerVenueClients,
  account: PrivateKeyAccount,
  p: { quoteToStock: boolean; amountIn: bigint; minOut: bigint; deadline: bigint },
): Promise<{ request: unknown; result: bigint }> {
  const { venue } = vc;
  const minOutNative = p.quoteToStock ? fromCanonicalStock(p.minOut, venue.deployment.stockDecimals) : p.minOut;
  const sim = await vc.publicClient.simulateContract({
    account,
    address: venue.deployment.saucerswap.swapRouter,
    abi: saucerRouterAbi,
    functionName: "exactInput",
    args: [
      {
        path: pathFor(venue, p.quoteToStock),
        recipient: account.address,
        deadline: p.deadline,
        amountIn: nativeIn(venue, p.quoteToStock, p.amountIn),
        amountOutMinimum: minOutNative,
      },
    ],
  });
  return { request: sim.request, result: canonicalOut(venue, p.quoteToStock, sim.result) };
}

/** Amount the bot received in a confirmed swap (bot units), from the pool's Swap event; null if not found. */
export function saucerAmountOut(venue: SaucerVenueConfig, receipt: TransactionReceipt, bot: Address, quoteToStock: boolean): bigint | null {
  const d = venue.deployment;
  const swaps = parseEventLogs({ abi: v3PoolAbi, eventName: "Swap", logs: receipt.logs }).filter(
    (l) => l.address.toLowerCase() === d.pool.toLowerCase() && l.args.recipient.toLowerCase() === bot.toLowerCase(),
  );
  const s = swaps[0];
  if (!s) return null;
  // pool deltas: the token the bot received is the negative one
  const outIsToken0 = quoteToStock ? d.stockIsCurrency0 : !d.stockIsCurrency0;
  const delta = outIsToken0 ? s.args.amount0 : s.args.amount1;
  if (delta >= 0n) return null;
  return canonicalOut(venue, quoteToStock, -delta);
}
