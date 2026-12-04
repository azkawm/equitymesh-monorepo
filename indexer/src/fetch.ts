import { hexToBigInt, hexToNumber, numberToHex, type Address, type Hex, type Log, type PublicClient } from "viem";
import type { RawLog } from "./decode";

/** The RPC calls the indexer makes (a viem PublicClient satisfies it; tests pass a fake). */
export interface LogClient {
  getBlockNumber(): Promise<bigint>;
  getLogs(args: { address: Address[]; fromBlock: bigint; toBlock: bigint; topics?: (Hex | Hex[] | null)[] }): Promise<Log[]>;
  getBlock(args: { blockNumber: bigint }): Promise<{ timestamp: bigint }>;
}

/**
 * LogClient over a viem PublicClient. eth_getLogs is called raw: viem's getLogs takes events, not
 * topic filters, and drops the blockTimestamp field some RPCs add (which saves a getBlock).
 */
export function rpcLogClient(client: PublicClient): LogClient {
  return {
    getBlockNumber: () => client.getBlockNumber({ cacheTime: 0 }),
    getBlock: ({ blockNumber }) => client.getBlock({ blockNumber }),
    async getLogs({ address, fromBlock, toBlock, topics }) {
      type RpcLog = { address: Address; data: Hex; topics: Hex[]; blockNumber: Hex | null; logIndex: Hex | null; transactionHash: Hex | null; blockHash: Hex | null; transactionIndex: Hex | null; removed?: boolean; blockTimestamp?: Hex };
      const raw = (await client.request({
        method: "eth_getLogs",
        params: [{ address, fromBlock: numberToHex(fromBlock), toBlock: numberToHex(toBlock), ...(topics ? { topics } : {}) }],
      } as never)) as RpcLog[];
      return raw
        .filter((l) => !l.removed)
        .map((l) => ({
          address: l.address,
          data: l.data,
          topics: l.topics as [Hex, ...Hex[]],
          blockNumber: l.blockNumber === null ? null : hexToBigInt(l.blockNumber),
          logIndex: l.logIndex === null ? null : hexToNumber(l.logIndex),
          transactionHash: l.transactionHash,
          blockHash: l.blockHash,
          transactionIndex: l.transactionIndex === null ? null : hexToNumber(l.transactionIndex),
          removed: false,
          ...(l.blockTimestamp ? { blockTimestamp: hexToBigInt(l.blockTimestamp) } : {}),
        })) as unknown as Log[];
    },
  };
}

/**
 * Block range per eth_getLogs call, adapted to what the RPC accepts: halves when the RPC refuses
 * a range (too many blocks or results), grows back slowly after successes, never above `max`.
 */
export class RangeSizer {
  size: number;
  private ok = 0;
  constructor(readonly max: number) {
    this.size = max;
  }
  shrink(): boolean {
    if (this.size <= 1) return false;
    this.size = Math.max(1, Math.floor(this.size / 2));
    this.ok = 0;
    return true;
  }
  success(): void {
    if (++this.ok >= 5 && this.size < this.max) {
      this.size = Math.min(this.max, this.size * 2);
      this.ok = 0;
    }
  }
}

/**
 * RPC errors that mean "ask for a smaller range" rather than "the RPC is down / rate-limited".
 * Providers word it differently: "block range is too large", "query returned more than 10000
 * results", "exceed maximum block range: 1000", "Log response size exceeded", "eth_getLogs is
 * limited to a 1000 range", "ranges over 10000 blocks are not supported".
 */
export function isRangeError(err: unknown): boolean {
  const e = err as { details?: unknown; shortMessage?: unknown; message?: unknown };
  const m = [e?.details, e?.shortMessage, e?.message].map((x) => String(x ?? "")).join(" ");
  if (/rate.?limit|429|too many requests|capacity/i.test(m)) return false;
  return /block range|range (is )?too (large|wide|big)|exceed(s|ed)? (the )?max(imum)?|query returned more than|more than \d+ (results|logs)|response size|too many (results|logs|blocks)|limited to a? ?\d+|ranges? over \d+|range limit|maximum.*range/i.test(m);
}

/** The RPC does not serve old blocks (pruned node, or a free tier limited to recent blocks). */
export function isHistoryError(err: unknown): boolean {
  const e = err as { details?: unknown; shortMessage?: unknown; message?: unknown };
  const m = [e?.details, e?.shortMessage, e?.message].map((x) => String(x ?? "")).join(" ");
  return /pruned|historical (queries|state|data)|outside the latest|archive|missing trie node|header not found|history (is )?(not )?(available|unavailable)/i.test(m);
}

/**
 * Uses `primary`; on the first history error switches every later call to `fallback` for good.
 */
export function withHistoryFallback(primary: LogClient, fallback: LogClient | undefined, onSwitch: (err: unknown) => void): LogClient {
  let active = primary;
  const call = async <T>(fn: (c: LogClient) => Promise<T>): Promise<T> => {
    try {
      return await fn(active);
    } catch (err) {
      if (!fallback || active === fallback || !isHistoryError(err)) throw err;
      active = fallback;
      onSwitch(err);
      return fn(active);
    }
  };
  return {
    getBlockNumber: () => call((c) => c.getBlockNumber()),
    getBlock: (a) => call((c) => c.getBlock(a)),
    getLogs: (a) => call((c) => c.getLogs(a)),
  };
}

/**
 * eth_getLogs for [from, to], shrinking the range on range errors. Returns the logs and the last
 * block actually covered (may be < to when the range had to shrink).
 */
export async function getLogsAdaptive(
  client: LogClient,
  sizer: RangeSizer,
  f: { addresses: Address[]; topics?: (Hex | Hex[] | null)[] },
  from: number,
  to: number,
): Promise<{ logs: RawLog[]; toBlock: number }> {
  for (;;) {
    const end = Math.min(to, from + sizer.size - 1);
    try {
      const logs = await client.getLogs({ address: f.addresses, fromBlock: BigInt(from), toBlock: BigInt(end), topics: f.topics });
      sizer.success();
      return { logs: logs as RawLog[], toBlock: end };
    } catch (err) {
      if (isRangeError(err) && sizer.shrink()) continue;
      throw err;
    }
  }
}

/** Block timestamps (unix ms) with a small cache; uses the log's blockTimestamp when the RPC sends one. */
export class BlockTimes {
  private cache = new Map<number, number>();
  constructor(
    private client: LogClient,
    private maxEntries = 5_000,
  ) {}

  async forLogs(logs: RawLog[]): Promise<Map<number, number>> {
    const out = new Map<number, number>();
    const missing = new Set<number>();
    for (const l of logs) {
      const n = Number(l.blockNumber);
      const fromLog = (l as { blockTimestamp?: bigint | Hex }).blockTimestamp;
      if (fromLog !== undefined && fromLog !== null) {
        this.put(n, Number(BigInt(fromLog)) * 1000);
      }
      const cached = this.cache.get(n);
      if (cached !== undefined) out.set(n, cached);
      else missing.add(n);
    }
    // a few at a time: public RPCs rate-limit bursts
    const list = [...missing];
    for (let i = 0; i < list.length; i += 5) {
      await Promise.all(
        list.slice(i, i + 5).map(async (n) => {
          const b = await this.client.getBlock({ blockNumber: BigInt(n) });
          const t = Number(b.timestamp) * 1000;
          this.put(n, t);
          out.set(n, t);
        }),
      );
    }
    return out;
  }

  private put(n: number, t: number) {
    if (this.cache.size >= this.maxEntries) this.cache.delete(this.cache.keys().next().value!);
    this.cache.set(n, t);
  }
}
