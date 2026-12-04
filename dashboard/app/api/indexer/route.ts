import { indexerStatus } from "@equitymesh/db";
import { chainName } from "../../../lib/server/chains";
import { getDb } from "../../../lib/server/db";
import { route } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const STALE_MS = Number(process.env.INDEXER_STALE_SEC ?? 120) * 1000;

/** Indexer progress per chain: newest indexed block, blocks behind, last update. */
export const GET = route(async () => {
  const cursors = await indexerStatus(await getDb());
  const now = Date.now();
  const chains = [...new Set(cursors.map((c) => c.chainId))].map((chainId) => {
    // the long-running log streams; pool-init streams stop for good once their pools are found
    const live = cursors.filter((c) => c.chainId === chainId && c.stream.startsWith("logs@"));
    const updatedAt = Math.max(...live.map((c) => Date.parse(c.updatedAt)));
    return {
      chainId,
      name: chainName(chainId),
      indexedBlock: Math.min(...live.map((c) => c.nextBlock - 1)),
      safeHeadBlock: Math.max(...live.map((c) => c.headBlock ?? 0)),
      lagBlocks: Math.max(...live.map((c) => c.lagBlocks ?? 0)),
      updatedAt: new Date(updatedAt).toISOString(),
      alive: now - updatedAt <= STALE_MS,
      streams: live,
    };
  });
  return { ok: chains.length > 0 && chains.every((c) => c.alive), staleAfterSec: STALE_MS / 1000, chains };
});
