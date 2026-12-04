import { encodeAbiParameters, encodeFunctionData, maxUint256, parseUnits, stringToHex } from "viem";
import { erc20Abi, hookAbi, oracleAbi, routerAbi, scaledUiAbi, stateViewAbi } from "../chain/abis";
import type { VenueClients, VenuePublicClient } from "../chain/clients";
import { readSaucerVenue, saucerLimits } from "../chain/saucer";
import type { V4VenueConfig } from "../config";
import { QUOTE_DECIMALS } from "../config/assets";
import { deviationBps, gapBps, priceE8FromSqrtPriceX96 } from "../math/price";
import type { PriceSource, ReferencePrice } from "../price/priceApi";
import type { MarketSnapshot, OracleReading, VenueReadError, VenueSnapshot } from "./types";

/**
 * Reads one venue at a single block: pool, hook, oracles, ERC-8056 state and bot balances
 * in one multicall, plus live gas price and the OP-stack L1 data fee for a typical swap.
 */
export async function readVenue(vc: VenueClients, bot: `0x${string}`): Promise<VenueSnapshot> {
  const { venue, publicClient } = vc;
  if (venue.venueType === "saucerswap-v2") return readSaucerVenue({ venue, publicClient }, bot);
  const d = venue.deployment;
  const block = await publicClient.getBlock({ blockTag: "latest" });
  const blockNumber = block.number;

  const [
    slot0,
    liquidity,
    stockRound,
    ethRound,
    paused,
    limits,
    uiMultiplier,
    newUiMultiplier,
    effectiveAt,
    botQuote,
    botStock,
  ] = await publicClient.multicall({
    blockNumber,
    allowFailure: false,
    contracts: [
      { address: d.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [d.poolId] },
      { address: d.stateView, abi: stateViewAbi, functionName: "getLiquidity", args: [d.poolId] },
      { address: d.stockOracle, abi: oracleAbi, functionName: "latestRoundData" },
      { address: d.ethOracle, abi: oracleAbi, functionName: "latestRoundData" },
      { address: d.hook, abi: hookAbi, functionName: "paused" },
      { address: d.hook, abi: hookAbi, functionName: "swapLimits", args: [d.poolId] },
      { address: d.stockToken, abi: scaledUiAbi, functionName: "uiMultiplier" },
      { address: d.stockToken, abi: scaledUiAbi, functionName: "newUIMultiplier" },
      { address: d.stockToken, abi: scaledUiAbi, functionName: "effectiveAt" },
      { address: d.quoteToken, abi: erc20Abi, functionName: "balanceOf", args: [bot] },
      { address: d.stockToken, abi: erc20Abi, functionName: "balanceOf", args: [bot] },
    ],
  });

  const [gasPriceWei, botEth, l1FeeWeiPerSwap] = await Promise.all([
    publicClient.getGasPrice(),
    publicClient.getBalance({ address: bot, blockNumber }),
    estimateSwapL1Fee(venue, publicClient, bot),
  ]);

  const [sqrtPriceX96, tick, , lpFee] = slot0;
  const midPriceE8 = priceE8FromSqrtPriceX96(sqrtPriceX96, d.stockIsCurrency0);
  const oracle = toOracleReading(stockRound, ethRound, block.timestamp);
  const [max0, max1] = limits;
  const pending = effectiveAt > block.timestamp;

  return {
    chainId: venue.chainId,
    name: venue.name,
    blockNumber,
    blockTimestamp: block.timestamp,
    poolId: d.poolId,
    stockIsCurrency0: d.stockIsCurrency0,
    sqrtPriceX96,
    tick,
    lpFee,
    midPriceE8,
    liquidity,
    oracle,
    deviationBps: deviationBps(midPriceE8, oracle.stockPriceE8),
    hook: {
      paused,
      maxQuotePerSwap: d.stockIsCurrency0 ? max1 : max0,
      maxStockPerSwap: d.stockIsCurrency0 ? max0 : max1,
    },
    stock: {
      uiMultiplier,
      pendingUiMultiplier: pending ? newUiMultiplier : null,
      pendingEffectiveAt: pending ? effectiveAt : null,
    },
    gas: { gasPriceWei, l1FeeWeiPerSwap, swapGasUnits: venue.swapGas },
    bot: { quote: botQuote, stock: botStock, eth: botEth },
  };
}

/** Fresh read of the hook's pause flag and per-swap limits (used by the risk engine). */
export async function readHookState(
  vc: VenueClients,
): Promise<{ paused: boolean; maxQuotePerSwap: bigint; maxStockPerSwap: bigint }> {
  const venue = vc.venue;
  if (venue.venueType === "saucerswap-v2") return saucerLimits(venue);
  const d = venue.deployment;
  const [paused, limits] = await vc.publicClient.multicall({
    allowFailure: false,
    contracts: [
      { address: d.hook, abi: hookAbi, functionName: "paused" },
      { address: d.hook, abi: hookAbi, functionName: "swapLimits", args: [d.poolId] },
    ],
  });
  const [max0, max1] = limits;
  return {
    paused,
    maxQuotePerSwap: d.stockIsCurrency0 ? max1 : max0,
    maxStockPerSwap: d.stockIsCurrency0 ? max0 : max1,
  };
}

type RoundData = readonly [bigint, bigint, bigint, bigint, bigint];

function toOracleReading(stock: RoundData, eth: RoundData, blockTimestamp: bigint): OracleReading {
  const [, stockAnswer, , stockUpdatedAt] = stock;
  const [, ethAnswer] = eth;
  if (stockAnswer <= 0n || ethAnswer <= 0n) throw new Error("oracle returned a non-positive price");
  const age = blockTimestamp > stockUpdatedAt ? blockTimestamp - stockUpdatedAt : 0n;
  return { stockPriceE8: stockAnswer, ethPriceE8: ethAnswer, updatedAt: stockUpdatedAt, ageSec: Number(age), source: "onchain" };
}

/**
 * L1 data fee (OP stack) for a representative router swap: 10,000 quote tokens (mUSDT) in, tagged hookData.
 * Calldata size, not the amounts, drives this fee. 0 on chains without one (Ethereum Sepolia);
 * null if the estimate fails.
 */
async function estimateSwapL1Fee(venue: V4VenueConfig, publicClient: VenuePublicClient, bot: `0x${string}`): Promise<bigint | null> {
  if (!venue.opStack) return 0n;
  const d = venue.deployment;
  try {
    const data = encodeFunctionData({
      abi: routerAbi,
      functionName: "swapExactInputSingle",
      args: [
        venue.poolKey,
        !d.stockIsCurrency0,
        parseUnits("10000", QUOTE_DECIMALS),
        1n,
        maxUint256,
        encodeAbiParameters([{ type: "bytes32" }], [stringToHex("equitymesh-baseline-bot", { size: 32 })]),
      ],
    });
    return await publicClient.estimateL1Fee({ account: bot, to: d.router, data, chain: venue.chain });
  } catch {
    return null;
  }
}

/**
 * Replaces the stock reference price of a venue with an off-chain one (the price API)
 * and recomputes the pool-vs-reference deviation. The ETH price stays the chain's own oracle.
 */
export function withReferencePrice(v: VenueSnapshot, ref: ReferencePrice, nowSec: bigint): VenueSnapshot {
  const age = nowSec > ref.calculatedAt ? nowSec - ref.calculatedAt : 0n;
  const oracle: OracleReading = {
    stockPriceE8: ref.priceE8,
    ethPriceE8: v.oracle.ethPriceE8,
    updatedAt: ref.calculatedAt,
    ageSec: Number(age),
    source: "api",
    provider: ref.provider,
  };
  return { ...v, oracle, deviationBps: deviationBps(v.midPriceE8, ref.priceE8) };
}

/**
 * Reads all venues in parallel. A venue that fails to read is reported in `errors` and
 * excluded; the snapshot is still returned so the cycle can log what happened.
 * With a `priceSource`, the API price replaces each chain's MockOracle as the stock reference;
 * if the API fails, `priceError` is set and the cycle must not trade.
 */
export async function takeSnapshot(
  clients: VenueClients[],
  bot: `0x${string}`,
  referenceChainId: number,
  priceSource: PriceSource | null = null,
  stock: { ticker: string; stockSymbol: string } = { ticker: "", stockSymbol: "" },
): Promise<MarketSnapshot> {
  const started = Date.now();
  const [settled, ref] = await Promise.all([
    Promise.allSettled(clients.map((c) => readVenue(c, bot))),
    priceSource ? priceSource().then((p) => ({ ok: true as const, p }), (e: unknown) => ({ ok: false as const, e })) : null,
  ]);
  let priceError: string | null = null;

  const venues: VenueSnapshot[] = [];
  const errors: VenueReadError[] = [];
  settled.forEach((r, i) => {
    const venue = clients[i]!.venue;
    if (r.status === "fulfilled") venues.push(r.value);
    else errors.push({ chainId: venue.chainId, name: venue.name, message: shortError(r.reason) });
  });

  if (ref && ref.ok) {
    const nowSec = BigInt(Math.floor(Date.now() / 1000));
    venues.forEach((v, i) => (venues[i] = withReferencePrice(v, ref.p, nowSec)));
  } else if (ref) {
    priceError = shortError(ref.e);
  }

  const active = venues.filter((v) => !v.hook.paused);
  const route = pickRoute(active);
  const reference = venues.find((v) => v.chainId === referenceChainId) ?? venues[0] ?? null;

  return {
    takenAt: new Date(started),
    ticker: stock.ticker,
    stockSymbol: stock.stockSymbol,
    oracle: reference?.oracle ?? null,
    venues,
    activeChainIds: active.map((v) => v.chainId),
    cheapestChainId: route?.cheapest.chainId ?? null,
    richestChainId: route?.richest.chainId ?? null,
    gapBps: route ? gapBps(route.cheapest.midPriceE8, route.richest.midPriceE8) : null,
    errors,
    priceError,
    readMs: Date.now() - started,
  };
}

/**
 * Cheapest and richest of the given (active) venues. Always two DIFFERENT venues; null with
 * fewer than two. Ties keep config order, so equal prices give a 0 bps gap, not a self-route.
 */
export function pickRoute<T extends { midPriceE8: bigint }>(active: T[]): { cheapest: T; richest: T } | null {
  if (active.length < 2) return null;
  const sorted = [...active].sort((a, b) => (a.midPriceE8 < b.midPriceE8 ? -1 : a.midPriceE8 > b.midPriceE8 ? 1 : 0));
  return { cheapest: sorted[0]!, richest: sorted[sorted.length - 1]! };
}

function shortError(err: unknown): string {
  if (err && typeof err === "object" && "shortMessage" in err && typeof err.shortMessage === "string") {
    return err.shortMessage;
  }
  return err instanceof Error ? err.message.split("\n")[0]! : String(err);
}
