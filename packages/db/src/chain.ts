import type { InStatement, InValue, Row } from "@libsql/client";
import type { Db } from "./client";
import { clampLimit, MAX_LIMIT, toMs } from "./queries";

/**
 * Chain events written by the indexer, and the queries over them. Amounts are raw-unit integer
 * strings, prices 8-decimal integer strings, times ISO strings on the way out (unix ms inside).
 */

// ---------------------------------------------------------------------------------------------
// rows the indexer writes
// ---------------------------------------------------------------------------------------------

interface EventBase {
  chainId: number;
  txHash: string;
  logIndex: number;
  blockNumber: number;
  /** unix ms */
  blockTime: number;
}

export type TraderLabel = "bot" | "noise" | "other";

export interface SwapRow extends EventBase {
  poolId: string;
  ticker: string;
  /** contract that called PoolManager.swap (our router, or someone else's) */
  sender: string;
  executorTag: string;
  amount0: string;
  amount1: string;
  sqrtPriceX96: string;
  tick: number;
  /** pool price after the swap, USD per stock token, 8 decimals */
  priceE8: string;
  /** EOA from our router's SwapExecuted; null when the swap did not go through our router */
  trader: string | null;
  traderLabel: TraderLabel;
  /** from the trader's side: BUY = stock out of the pool */
  side: "BUY" | "SELL";
  quoteAmount: string;
  stockAmount: string;
}

export interface PoolInitRow extends EventBase {
  poolId: string;
  ticker: string;
  sqrtPriceX96: string;
  tick: number;
  priceE8: string;
}

export interface LiquidityRow extends EventBase {
  poolId: string;
  ticker: string | null;
  liquidityDelta: string;
  amount0: string;
  amount1: string;
}

export interface AdminEventRow extends EventBase {
  contract: string;
  event: string;
  poolId: string | null;
  ticker: string | null;
  data: Record<string, unknown>;
}

export type OracleKind = "mock-stock" | "mock-eth" | "feed";

export interface OraclePriceRow extends EventBase {
  oracle: string;
  kind: OracleKind;
  /** stock ticker, or "ETH" for the ETH/USD oracle */
  ticker: string;
  priceE8: string;
  observedAtSec: number | null;
  marketOpen: boolean | null;
}

export interface ChunkRows {
  swaps?: SwapRow[];
  inits?: PoolInitRow[];
  liquidity?: LiquidityRow[];
  admin?: AdminEventRow[];
  oracle?: OraclePriceRow[];
}

const base = (r: EventBase): InValue[] => [r.chainId, r.txHash, r.logIndex, r.blockNumber, r.blockTime];

export function chunkStatements(rows: ChunkRows): InStatement[] {
  const out: InStatement[] = [];
  for (const s of rows.swaps ?? []) {
    out.push({
      sql: `INSERT OR IGNORE INTO pool_swaps (chain_id, tx_hash, log_index, block_number, block_time, pool_id, ticker, sender, executor_tag,
              amount0, amount1, sqrt_price_x96, tick, price_e8, trader, trader_label, side, quote_amount, stock_amount)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [...base(s), s.poolId, s.ticker, s.sender, s.executorTag, s.amount0, s.amount1, s.sqrtPriceX96, s.tick, Number(s.priceE8),
        s.trader, s.traderLabel, s.side, Number(s.quoteAmount), s.stockAmount],
    });
  }
  for (const i of rows.inits ?? []) {
    out.push({
      sql: `INSERT OR IGNORE INTO pool_inits (chain_id, tx_hash, log_index, block_number, block_time, pool_id, ticker, sqrt_price_x96, tick, price_e8)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [...base(i), i.poolId, i.ticker, i.sqrtPriceX96, i.tick, Number(i.priceE8)],
    });
  }
  for (const l of rows.liquidity ?? []) {
    out.push({
      sql: `INSERT OR IGNORE INTO liquidity_events (chain_id, tx_hash, log_index, block_number, block_time, pool_id, ticker, liquidity_delta, amount0, amount1)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [...base(l), l.poolId, l.ticker, l.liquidityDelta, l.amount0, l.amount1],
    });
  }
  for (const a of rows.admin ?? []) {
    out.push({
      sql: `INSERT OR IGNORE INTO admin_events (chain_id, tx_hash, log_index, block_number, block_time, contract, event, pool_id, ticker, data)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [...base(a), a.contract, a.event, a.poolId, a.ticker, JSON.stringify(a.data)],
    });
  }
  for (const o of rows.oracle ?? []) {
    out.push({
      sql: `INSERT OR IGNORE INTO oracle_prices (chain_id, tx_hash, log_index, block_number, block_time, oracle, kind, ticker, price_e8, observed_at_sec, market_open)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      args: [...base(o), o.oracle, o.kind, o.ticker, Number(o.priceE8), o.observedAtSec, o.marketOpen === null ? null : o.marketOpen ? 1 : 0],
    });
  }
  return out;
}

/**
 * Writes one getLogs chunk and moves the stream's cursor past it, atomically: a crash between
 * the two can never skip blocks (the chunk is simply read again; inserts are idempotent).
 */
export async function recordChunk(
  db: Db,
  c: { chainId: number; stream: string; toBlock: number; headBlock: number },
  rows: ChunkRows,
  now = Date.now(),
): Promise<void> {
  await db.batch(
    [
      ...chunkStatements(rows),
      {
        sql: `INSERT INTO chain_cursors (chain_id, stream, next_block, head_block, updated_at) VALUES (?, ?, ?, ?, ?)
              ON CONFLICT (chain_id, stream) DO UPDATE SET next_block = excluded.next_block, head_block = excluded.head_block, updated_at = excluded.updated_at`,
        args: [c.chainId, c.stream, c.toBlock + 1, c.headBlock, now],
      },
    ],
    "write",
  );
}

/** Next block to read for a stream, or null when it has never run. */
export async function getCursor(db: Db, chainId: number, stream: string): Promise<number | null> {
  const rs = await db.execute({ sql: `SELECT next_block FROM chain_cursors WHERE chain_id = ? AND stream = ?`, args: [chainId, stream] });
  return rs.rows.length ? Number(rs.rows[0]!.next_block) : null;
}

/** Pool ids (lower-case) whose Initialize event is indexed on a chain. */
export async function indexedPoolIds(db: Db, chainId: number): Promise<Set<string>> {
  const rs = await db.execute({ sql: `SELECT pool_id FROM pool_inits WHERE chain_id = ?`, args: [chainId] });
  return new Set(rs.rows.map((r) => String(r.pool_id)));
}

// ---------------------------------------------------------------------------------------------
// queries
// ---------------------------------------------------------------------------------------------

const iso = (ms: unknown) => new Date(Number(ms)).toISOString();

export interface IndexerCursor {
  chainId: number;
  stream: string;
  nextBlock: number;
  headBlock: number | null;
  /** blocks between the chain head (minus confirmations) and what is indexed */
  lagBlocks: number | null;
  updatedAt: string;
}

export async function indexerStatus(db: Db): Promise<IndexerCursor[]> {
  const rs = await db.execute(`SELECT * FROM chain_cursors ORDER BY chain_id, stream`);
  return rs.rows.map((r) => {
    const head = r.head_block === null ? null : Number(r.head_block);
    return {
      chainId: Number(r.chain_id),
      stream: String(r.stream),
      nextBlock: Number(r.next_block),
      headBlock: head,
      lagBlocks: head === null ? null : Math.max(0, head - Number(r.next_block) + 1),
      updatedAt: iso(r.updated_at),
    };
  });
}

export interface SwapItem {
  chainId: number;
  txHash: string;
  logIndex: number;
  blockNumber: number;
  time: string;
  ticker: string;
  poolId: string;
  side: "BUY" | "SELL";
  trader: string | null;
  traderLabel: TraderLabel;
  quoteAmount: string;
  stockAmount: string;
  priceE8: string;
  tick: number;
}

function swapItem(r: Row): SwapItem {
  return {
    chainId: Number(r.chain_id),
    txHash: String(r.tx_hash),
    logIndex: Number(r.log_index),
    blockNumber: Number(r.block_number),
    time: iso(r.block_time),
    ticker: String(r.ticker),
    poolId: String(r.pool_id),
    side: String(r.side) as "BUY" | "SELL",
    trader: r.trader === null ? null : String(r.trader),
    traderLabel: String(r.trader_label) as TraderLabel,
    quoteAmount: String(r.quote_amount),
    stockAmount: String(r.stock_amount),
    priceE8: String(r.price_e8),
    tick: Number(r.tick),
  };
}

export interface SwapFilter {
  ticker?: string;
  chainId?: number;
  trader?: TraderLabel;
  before?: string | number;
  limit?: number;
}

/** Swaps, newest first. Next page: before = the last item's `time`. */
export async function listSwaps(db: Db, f: SwapFilter = {}): Promise<{ items: SwapItem[]; nextBefore: string | null }> {
  const limit = clampLimit(f.limit);
  const where: string[] = [];
  const args: InValue[] = [];
  if (f.ticker) where.push("ticker = ?"), args.push(f.ticker);
  if (f.chainId !== undefined) where.push("chain_id = ?"), args.push(f.chainId);
  if (f.trader) where.push("trader_label = ?"), args.push(f.trader);
  const before = toMs(f.before);
  if (before !== null) where.push("block_time < ?"), args.push(before);
  const rs = await db.execute({
    sql: `SELECT * FROM pool_swaps ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY block_time DESC, log_index DESC LIMIT ?`,
    args: [...args, limit],
  });
  const items = rs.rows.map(swapItem);
  return { items, nextBefore: items.length === limit ? items[items.length - 1]!.time : null };
}

export interface PricePoint {
  chainId: number;
  /** unix ms */
  t: number;
  priceE8: bigint;
  kind: "init" | "swap";
  traderLabel: TraderLabel | null;
}

/**
 * Pool price points for one stock, oldest first: each pool's initial price, then the price after
 * every swap. Also returns, per chain, the last price before `from` so a chart starts at the
 * right level instead of empty.
 */
export async function poolPricePoints(
  db: Db,
  f: { ticker: string; from?: string | number; to?: string | number; limit?: number },
): Promise<{ points: PricePoint[]; before: PricePoint[] }> {
  const from = toMs(f.from) ?? 0;
  const to = toMs(f.to) ?? Number.MAX_SAFE_INTEGER;
  const limit = f.limit ?? 20_000;
  const series = `
    SELECT chain_id, block_time AS t, block_number, log_index, price_e8, 'init' AS kind, NULL AS trader_label FROM pool_inits WHERE ticker = ?
    UNION ALL
    SELECT chain_id, block_time AS t, block_number, log_index, price_e8, 'swap' AS kind, trader_label FROM pool_swaps WHERE ticker = ?`;
  const toPoint = (r: Row): PricePoint => ({
    chainId: Number(r.chain_id),
    t: Number(r.t),
    priceE8: BigInt(r.price_e8 as number),
    kind: String(r.kind) as "init" | "swap",
    traderLabel: r.trader_label === null ? null : (String(r.trader_label) as TraderLabel),
  });
  const [inRange, before] = await Promise.all([
    db.execute({
      sql: `SELECT * FROM (${series}) WHERE t >= ? AND t <= ? ORDER BY t, block_number, log_index LIMIT ?`,
      args: [f.ticker, f.ticker, from, to, limit],
    }),
    db.execute({
      sql: `SELECT s.* FROM (${series}) s
            JOIN (SELECT chain_id AS c, MAX(t) AS mt FROM (${series}) WHERE t < ? GROUP BY chain_id) last
              ON last.c = s.chain_id AND last.mt = s.t
            ORDER BY s.chain_id, s.block_number, s.log_index`,
      args: [f.ticker, f.ticker, f.ticker, f.ticker, from],
    }),
  ]);
  // several points can share the last timestamp (same block): keep the latest per chain
  const lastBefore = new Map<number, PricePoint>();
  for (const p of before.rows.map(toPoint)) lastBefore.set(p.chainId, p);
  return { points: inRange.rows.map(toPoint), before: [...lastBefore.values()] };
}

export interface OraclePriceItem {
  chainId: number;
  time: string;
  oracle: string;
  kind: OracleKind;
  ticker: string;
  priceE8: string;
  observedAt: string | null;
  marketOpen: boolean | null;
  txHash: string;
}

/** On-chain oracle updates for one ticker ("ETH" for the ETH oracle), oldest first. */
export async function oraclePriceHistory(
  db: Db,
  f: { ticker: string; chainId?: number; kind?: OracleKind; from?: string | number; to?: string | number; limit?: number },
): Promise<OraclePriceItem[]> {
  const where = ["ticker = ?"];
  const args: InValue[] = [f.ticker];
  if (f.chainId !== undefined) where.push("chain_id = ?"), args.push(f.chainId);
  if (f.kind) where.push("kind = ?"), args.push(f.kind);
  const from = toMs(f.from);
  const to = toMs(f.to);
  if (from !== null) where.push("block_time >= ?"), args.push(from);
  if (to !== null) where.push("block_time <= ?"), args.push(to);
  const rs = await db.execute({
    sql: `SELECT * FROM oracle_prices WHERE ${where.join(" AND ")} ORDER BY block_time DESC, log_index DESC LIMIT ?`,
    args: [...args, clampLimit(f.limit, MAX_LIMIT)],
  });
  return rs.rows.map(toOracleItem).reverse();
}

/**
 * The newest update of every oracle (one row per chain, ticker and kind), so a chain whose pushes
 * stopped still shows up with its last update instead of falling out of a time window.
 */
export async function latestOraclePrices(db: Db, f: { kind?: OracleKind } = {}): Promise<OraclePriceItem[]> {
  const rs = await db.execute({
    sql: `SELECT * FROM (
            SELECT *, ROW_NUMBER() OVER (PARTITION BY chain_id, ticker, kind ORDER BY block_time DESC, log_index DESC) AS rn
            FROM oracle_prices ${f.kind ? "WHERE kind = ?" : ""}
          ) WHERE rn = 1
          ORDER BY chain_id, ticker, kind`,
    args: f.kind ? [f.kind] : [],
  });
  return rs.rows.map(toOracleItem);
}

function toOracleItem(r: Row): OraclePriceItem {
  return {
    chainId: Number(r.chain_id),
    time: iso(r.block_time),
    oracle: String(r.oracle),
    kind: String(r.kind) as OracleKind,
    ticker: String(r.ticker),
    priceE8: String(r.price_e8),
    observedAt: r.observed_at_sec === null ? null : new Date(Number(r.observed_at_sec) * 1000).toISOString(),
    marketOpen: r.market_open === null ? null : Number(r.market_open) === 1,
    txHash: String(r.tx_hash),
  };
}
