import { openDb, type Db } from "@equitymesh/db";
import { createPublicClient, http, type PublicClient } from "viem";
import { loadIndexerEnv, planChains, type ChainPlan } from "./config";
import { rpcLogClient, withHistoryFallback } from "./fetch";
import { ChainIndexer, type StreamProgress } from "./indexer";

/**
 * EquityMesh indexer.
 *   npm run indexer          follow every chain (poll every INDEXER_POLL_SEC)
 *   npm run indexer:once     catch up to the safe head on every chain, then exit
 * Reads only public chain data; needs RPC URLs, never a private key.
 */

const once = process.argv.includes("--once");
const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });
const ts = () => new Date().toISOString().slice(11, 19);
const short = (msg: unknown) => String((msg as Error)?.message ?? msg).split("\n")[0]!.slice(0, 200);

function logChunk(p: StreamProgress) {
  const found = Object.entries(p.counts).filter(([, n]) => n > 0).map(([k, n]) => `${n} ${k}`);
  const behind = p.safeHead - p.toBlock;
  // backfill progress and found events; quiet when following the head with nothing new
  if (found.length === 0 && behind === 0) return;
  console.log(`${ts()} ${p.chainId} ${p.stream.padEnd(16)} ${p.fromBlock}..${p.toBlock}${behind ? ` (${behind} behind)` : ""}${found.length ? `  ${found.join(", ")}` : ""}`);
}

async function runChain(idx: ChainIndexer, pollMs: number, signal: AbortSignal): Promise<void> {
  let failures = 0;
  while (!signal.aborted) {
    try {
      const { caughtUp, safeHead } = await idx.pass();
      if (failures > 0) console.log(`${ts()} ${idx.plan.chainId} recovered`);
      failures = 0;
      if (once && caughtUp) {
        console.log(`${ts()} ${idx.plan.chainId} ${idx.plan.name}: caught up to block ${safeHead}`);
        return;
      }
      if (caughtUp) await sleep(pollMs, signal);
    } catch (err) {
      failures++;
      const wait = Math.min(60_000, 2_000 * 2 ** Math.min(failures, 5));
      console.warn(`${ts()} ${idx.plan.chainId} error (retry in ${wait / 1000}s): ${short(err)}`);
      if (once && failures >= 5) throw new Error(`${idx.plan.name}: giving up after ${failures} errors`);
      await sleep(wait, signal);
    }
  }
}

async function main() {
  const { env, files } = loadIndexerEnv();
  const plans: ChainPlan[] = planChains(env);
  const db: Db = await openDb({ url: env.DATABASE_URL, authToken: env.DATABASE_AUTH_TOKEN });

  console.log(`EquityMesh indexer ${once ? "(catch up once)" : `(poll ${env.INDEXER_POLL_SEC}s)`}`);
  console.log(`  config   ${files.length ? files.join(", ") : "(environment only)"}`);
  console.log(`  database ${env.DATABASE_URL ?? "data/equitymesh.db"}`);
  for (const p of plans) {
    const feed = [...p.roles.values()].some((r) => r.kind === "feed-oracle") ? ", feed oracle" : "";
    console.log(
      `  ${String(p.chainId).padEnd(8)} ${p.name}: ${p.pools.size} pools${feed}, ${p.streams.length} streams, ` +
        `${p.confirmations} confirmations, rpc ${new URL(p.rpcUrl).host} (${p.rpcSource})`,
    );
  }

  const ctrl = new AbortController();
  const stop = () => {
    if (ctrl.signal.aborted) process.exit(130);
    console.log("stopping (Ctrl+C again to force)...");
    ctrl.abort();
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  const indexers = plans.map((p) => {
    const rpc = (url: string) =>
      rpcLogClient(createPublicClient({ chain: p.chain, transport: http(url, { retryCount: 3, timeout: 30_000 }) }) as PublicClient);
    const client = withHistoryFallback(rpc(p.rpcUrl), p.fallbackRpcUrl ? rpc(p.fallbackRpcUrl) : undefined, (err) =>
      console.warn(
        `${ts()} ${p.chainId} ${new URL(p.rpcUrl).host} does not serve old blocks (${short(err).slice(0, 80)}); ` +
          `using ${new URL(p.fallbackRpcUrl!).host}. Set INDEXER_*_RPC_URL to choose another.`,
      ),
    );
    return new ChainIndexer(p, client, db, { maxRange: env.INDEXER_MAX_RANGE, onChunk: logChunk });
  });

  const results = await Promise.allSettled(indexers.map((i) => runChain(i, env.INDEXER_POLL_SEC * 1000, ctrl.signal)));
  db.close();
  const failed = results.filter((r) => r.status === "rejected");
  for (const f of failed) console.error(short((f as PromiseRejectedResult).reason));
  process.exitCode = failed.length ? 1 : 0;
}

main().catch((err) => {
  console.error(short(err));
  process.exit(1);
});
