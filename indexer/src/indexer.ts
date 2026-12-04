import { getCursor, indexedPoolIds, recordChunk, type ChunkRows, type Db } from "@equitymesh/db";
import { lower, type ChainPlan, type Stream } from "./config";
import { decodeChunk, type DecodeContext } from "./decode";
import { BlockTimes, getLogsAdaptive, RangeSizer, type LogClient } from "./fetch";

export interface StreamProgress {
  chainId: number;
  stream: string;
  fromBlock: number;
  toBlock: number;
  safeHead: number;
  counts: Record<keyof ChunkRows, number>;
}

export interface ChainIndexerOptions {
  maxRange: number;
  /** getLogs chunks per stream per pass, so one long backfill does not starve the other streams */
  maxChunksPerPass?: number;
  onChunk?: (p: StreamProgress) => void;
}

const count = (rows: ChunkRows): Record<keyof ChunkRows, number> => ({
  swaps: rows.swaps?.length ?? 0,
  inits: rows.inits?.length ?? 0,
  liquidity: rows.liquidity?.length ?? 0,
  admin: rows.admin?.length ?? 0,
  oracle: rows.oracle?.length ?? 0,
});

/**
 * Indexes one chain. Each pass reads every stream from its cursor up to head - confirmations,
 * one getLogs chunk at a time, writing each chunk together with its cursor (crash-safe and
 * idempotent: a re-read range inserts nothing new).
 */
export class ChainIndexer {
  private sizer: RangeSizer;
  private times: BlockTimes;
  private ctx: DecodeContext;
  private doneInits = new Set<string>();

  constructor(
    readonly plan: ChainPlan,
    private client: LogClient,
    private db: Db,
    private opts: ChainIndexerOptions,
  ) {
    this.sizer = new RangeSizer(opts.maxRange);
    this.times = new BlockTimes(client);
    this.ctx = {
      chainId: plan.chainId,
      roles: plan.roles,
      pools: plan.pools,
      feedAssets: plan.feedAssets,
      bot: plan.bot,
      noiseTrader: plan.noiseTrader,
      poolManager: plan.deployment.venueType === "uniswap-v4" ? plan.deployment.poolManager : undefined,
    };
  }

  /** Safe head: the newest block this chain indexes up to. */
  async safeHead(): Promise<number> {
    return Math.max(0, Number(await this.client.getBlockNumber()) - this.plan.confirmations);
  }

  /** One pass over every stream. Returns true when every stream reached the safe head. */
  async pass(): Promise<{ caughtUp: boolean; safeHead: number }> {
    const safeHead = await this.safeHead();
    let caughtUp = true;
    for (const stream of this.plan.streams) {
      if (!(await this.syncStream(stream, safeHead))) caughtUp = false;
    }
    return { caughtUp, safeHead };
  }

  private async initStreamDone(stream: Stream): Promise<boolean> {
    if (!stream.poolIds) return false;
    if (this.doneInits.has(stream.key)) return true;
    const have = await indexedPoolIds(this.db, this.plan.chainId);
    const done = stream.poolIds.every((id) => have.has(lower(id)));
    if (done) this.doneInits.add(stream.key);
    return done;
  }

  /** Reads up to maxChunksPerPass chunks of one stream. Returns true when it is at the safe head (or finished). */
  private async syncStream(stream: Stream, safeHead: number): Promise<boolean> {
    if (await this.initStreamDone(stream)) return true;
    let next = (await getCursor(this.db, this.plan.chainId, stream.key)) ?? stream.fromBlock;
    const maxChunks = this.opts.maxChunksPerPass ?? 50;
    for (let i = 0; i < maxChunks && next <= safeHead; i++) {
      const { logs, toBlock } = await getLogsAdaptive(this.client, this.sizer, stream, next, safeHead);
      const times = logs.length ? await this.times.forLogs(logs) : new Map<number, number>();
      const rows = decodeChunk(this.ctx, logs, times);
      await recordChunk(this.db, { chainId: this.plan.chainId, stream: stream.key, toBlock, headBlock: safeHead }, rows);
      this.opts.onChunk?.({ chainId: this.plan.chainId, stream: stream.key, fromBlock: next, toBlock, safeHead, counts: count(rows) });
      next = toBlock + 1;
      if (rows.inits?.length && (await this.initStreamDone(stream))) return true;
    }
    return next > safeHead;
  }
}
