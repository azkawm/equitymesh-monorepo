import { priceE8FromSqrtPriceX96, toCanonicalStock } from "@equitymesh/core/price";
import type { AdminEventRow, ChunkRows, LiquidityRow, OraclePriceRow, PoolInitRow, SwapRow, TraderLabel } from "@equitymesh/db";
import { decodeEventLog, type Abi, type Address, type Hex, type Log } from "viem";
import { FEED_ORACLE_EVENTS, HOOK_EVENTS, MOCK_ORACLE_EVENTS, POOL_MANAGER_EVENTS, ROUTER_EVENTS, V3_POOL_EVENTS } from "./abi";
import { lower, type AddressRole, type PoolInfo } from "./config";

/** What the decoder needs to know about one chain (a subset of ChainPlan). */
export interface DecodeContext {
  chainId: number;
  roles: Map<string, AddressRole>;
  pools: Map<string, PoolInfo>;
  feedAssets: Map<string, string>;
  bot: Address;
  noiseTrader: Address;
  /** Uniswap v4 PoolManager; undefined on SaucerSwap (v3) chains, where each pool emits its own events */
  poolManager?: Address;
}

export type RawLog = Pick<Log<bigint, number, false>, "address" | "data" | "topics" | "blockNumber" | "logIndex" | "transactionHash">;

interface Decoded {
  log: RawLog;
  eventName: string;
  args: Record<string, unknown>;
  base: { chainId: number; txHash: string; logIndex: number; blockNumber: number; blockTime: number };
}

const abs = (v: bigint) => (v < 0n ? -v : v);
const ZERO_TAG = `0x${"0".repeat(64)}`;

/** bigint-safe JSON for admin_events.data */
const plain = (args: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(args).map(([k, v]) => [k, typeof v === "bigint" ? v.toString() : v]));

function abiFor(ctx: DecodeContext, address: string): Abi | null {
  if (ctx.poolManager && lower(address) === lower(ctx.poolManager)) return POOL_MANAGER_EVENTS;
  const role = ctx.roles.get(lower(address));
  if (!role) return null;
  switch (role.kind) {
    case "hook":
      return HOOK_EVENTS;
    case "router":
      return ROUTER_EVENTS;
    case "eth-oracle":
    case "stock-oracle":
      return MOCK_ORACLE_EVENTS;
    case "feed-oracle":
      return FEED_ORACLE_EVENTS;
    case "v3-pool":
      return V3_POOL_EVENTS;
  }
}

export function traderLabel(ctx: Pick<DecodeContext, "bot" | "noiseTrader">, trader: string | null): TraderLabel {
  if (trader && lower(trader) === lower(ctx.bot)) return "bot";
  if (trader && lower(trader) === lower(ctx.noiseTrader)) return "noise";
  return "other";
}

/**
 * Turns one chunk of logs into database rows. `blockTimes` maps block number -> unix ms.
 * Events this indexer does not know (e.g. OwnershipTransferred) and logs from other contracts
 * are skipped. A hook swap is joined with the router's SwapExecuted in the same transaction
 * (same pool, emitted right after it) to learn the trader; swaps through other routers keep
 * trader = null and label "other".
 *
 * SaucerSwap V2 (v3) pools: Swap carries the pool's deltas (positive = paid in) and the recipient,
 * which is the trader for single-hop router swaps (the bot / noise trader receive their own output).
 * Stock amounts (stockAmount) are stored in 18-decimal units on every chain; amount0 / amount1 stay
 * raw (8-decimal HTS stock on Hedera). The pool id is the pool address.
 */
export function decodeChunk(ctx: DecodeContext, logs: RawLog[], blockTimes: Map<number, number>): ChunkRows {
  const decoded: Decoded[] = [];
  for (const log of logs) {
    const abi = abiFor(ctx, log.address);
    if (!abi || log.blockNumber === null || log.logIndex === null || log.transactionHash === null) continue;
    let ev: { eventName: string; args: unknown };
    try {
      ev = decodeEventLog({ abi, data: log.data, topics: log.topics as [Hex, ...Hex[]], strict: true });
    } catch {
      continue; // an event we do not index
    }
    const blockNumber = Number(log.blockNumber);
    const blockTime = blockTimes.get(blockNumber);
    if (blockTime === undefined) throw new Error(`missing timestamp for block ${blockNumber} on chain ${ctx.chainId}`);
    decoded.push({
      log,
      eventName: ev.eventName,
      args: ev.args as Record<string, unknown>,
      base: { chainId: ctx.chainId, txHash: log.transactionHash, logIndex: log.logIndex, blockNumber, blockTime },
    });
  }
  decoded.sort((a, b) => a.base.blockNumber - b.base.blockNumber || a.base.logIndex - b.base.logIndex);

  // router SwapExecuted per (tx, pool), in log order, to attach traders to hook swaps
  const routerSwaps = new Map<string, { logIndex: number; trader: string; used: boolean }[]>();
  for (const d of decoded) {
    if (d.eventName !== "SwapExecuted") continue;
    const k = `${d.base.txHash}:${lower(d.args.poolId as string)}`;
    routerSwaps.set(k, [...(routerSwaps.get(k) ?? []), { logIndex: d.base.logIndex, trader: d.args.trader as string, used: false }]);
  }

  const swaps: SwapRow[] = [];
  const inits: PoolInitRow[] = [];
  const liquidity: LiquidityRow[] = [];
  const admin: AdminEventRow[] = [];
  const oracle: OraclePriceRow[] = [];

  for (const d of decoded) {
    const a = d.args;
    const role = ctx.roles.get(lower(d.log.address));
    switch (d.eventName) {
      case "EquityMeshSwap": {
        const poolId = lower(a.poolId as string);
        const pool = ctx.pools.get(poolId);
        if (!pool) break; // a pool on our hook that is not in the deployment file
        const amount0 = a.amount0 as bigint;
        const amount1 = a.amount1 as bigint;
        const sqrtPriceX96 = a.sqrtPriceX96After as bigint;
        // v4 swap delta, swapper's side: positive = received from the pool, negative = paid in
        const stockDelta = pool.stockIsCurrency0 ? amount0 : amount1;
        const quoteDelta = pool.stockIsCurrency0 ? amount1 : amount0;
        const match = routerSwaps.get(`${d.base.txHash}:${poolId}`)?.find((r) => !r.used && r.logIndex > d.base.logIndex);
        if (match) match.used = true;
        const trader = match?.trader ?? null;
        swaps.push({
          ...d.base,
          poolId,
          ticker: pool.ticker,
          sender: a.sender as string,
          executorTag: a.executorTag as string,
          amount0: amount0.toString(),
          amount1: amount1.toString(),
          sqrtPriceX96: sqrtPriceX96.toString(),
          tick: Number(a.tickAfter),
          priceE8: priceE8FromSqrtPriceX96(sqrtPriceX96, pool.stockIsCurrency0, pool.stockDecimals).toString(),
          trader,
          traderLabel: traderLabel(ctx, trader),
          side: stockDelta > 0n ? "BUY" : "SELL",
          quoteAmount: abs(quoteDelta).toString(),
          stockAmount: abs(stockDelta).toString(),
        });
        break;
      }
      case "Swap": {
        if (role?.kind !== "v3-pool") break;
        const poolId = lower(d.log.address);
        const pool = ctx.pools.get(poolId);
        if (!pool) break;
        const amount0 = a.amount0 as bigint;
        const amount1 = a.amount1 as bigint;
        const sqrtPriceX96 = a.sqrtPriceX96 as bigint;
        // pool side: positive = paid into the pool; the trader BUYS when stock leaves the pool
        const stockDelta = pool.stockIsCurrency0 ? amount0 : amount1;
        const quoteDelta = pool.stockIsCurrency0 ? amount1 : amount0;
        const trader = a.recipient as string;
        swaps.push({
          ...d.base,
          poolId,
          ticker: pool.ticker,
          sender: a.sender as string,
          executorTag: ZERO_TAG,
          amount0: amount0.toString(),
          amount1: amount1.toString(),
          sqrtPriceX96: sqrtPriceX96.toString(),
          tick: Number(a.tick),
          priceE8: priceE8FromSqrtPriceX96(sqrtPriceX96, pool.stockIsCurrency0, pool.stockDecimals).toString(),
          trader,
          traderLabel: traderLabel(ctx, trader),
          side: stockDelta < 0n ? "BUY" : "SELL",
          quoteAmount: abs(quoteDelta).toString(),
          stockAmount: toCanonicalStock(abs(stockDelta), pool.stockDecimals).toString(),
        });
        break;
      }
      case "Mint":
      case "Burn": {
        if (role?.kind !== "v3-pool") break;
        const poolId = lower(d.log.address);
        // same sign convention as the v4 router's LiquidityModified: caller deltas (adding = paying in = negative)
        const sign = d.eventName === "Mint" ? -1n : 1n;
        liquidity.push({
          ...d.base,
          poolId,
          ticker: ctx.pools.get(poolId)?.ticker ?? null,
          liquidityDelta: ((a.amount as bigint) * -sign).toString(),
          amount0: ((a.amount0 as bigint) * sign).toString(),
          amount1: ((a.amount1 as bigint) * sign).toString(),
        });
        break;
      }
      case "Initialize": {
        const poolId = role?.kind === "v3-pool" ? lower(d.log.address) : lower(a.id as string);
        const pool = ctx.pools.get(poolId);
        if (!pool) break;
        const sqrtPriceX96 = a.sqrtPriceX96 as bigint;
        inits.push({
          ...d.base,
          poolId,
          ticker: pool.ticker,
          sqrtPriceX96: sqrtPriceX96.toString(),
          tick: Number(a.tick),
          priceE8: priceE8FromSqrtPriceX96(sqrtPriceX96, pool.stockIsCurrency0, pool.stockDecimals).toString(),
        });
        break;
      }
      case "LiquidityModified": {
        const poolId = lower(a.poolId as string);
        liquidity.push({
          ...d.base,
          poolId,
          ticker: ctx.pools.get(poolId)?.ticker ?? null,
          liquidityDelta: (a.liquidityDelta as bigint).toString(),
          amount0: (a.amount0 as bigint).toString(),
          amount1: (a.amount1 as bigint).toString(),
        });
        break;
      }
      case "PoolRegistered":
      case "SwapLimitSet":
      case "PausedSet": {
        const poolId = typeof a.poolId === "string" ? lower(a.poolId) : null;
        admin.push({
          ...d.base,
          contract: lower(d.log.address),
          event: d.eventName,
          poolId,
          ticker: poolId ? (ctx.pools.get(poolId)?.ticker ?? null) : null,
          data: plain(a),
        });
        break;
      }
      case "PriceUpdated": {
        if (role?.kind === "feed-oracle") {
          const ticker = ctx.feedAssets.get(lower(a.assetId as string));
          if (!ticker) break; // a feed asset we do not trade
          oracle.push({
            ...d.base,
            oracle: lower(d.log.address),
            kind: "feed",
            ticker,
            priceE8: (a.price as bigint).toString(),
            observedAtSec: Number(a.observedAt),
            marketOpen: a.marketOpen as boolean,
          });
        } else if (role?.kind === "stock-oracle" || role?.kind === "eth-oracle") {
          oracle.push({
            ...d.base,
            oracle: lower(d.log.address),
            kind: role.kind === "eth-oracle" ? "mock-eth" : "mock-stock",
            ticker: role.kind === "eth-oracle" ? role.symbol : role.ticker,
            priceE8: (a.answer as bigint).toString(),
            observedAtSec: Number(a.updatedAt),
            marketOpen: null,
          });
        }
        break;
      }
    }
  }
  return { swaps, inits, liquidity, admin, oracle };
}
