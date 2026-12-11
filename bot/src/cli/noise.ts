/**
 * EquityMesh noise trader: random "retail" swaps that push one pool at a time 3.5-4.5% away from the
 * reference price, so the bot has real cross-chain gaps to trade. Uses the NOISE TRADER wallet only
 * (never the bot's or the deployer's: the bot and the feed sign with those).
 *
 * The cycle (src/noise/cycle.ts): push on one chain -> wait until the bot closed that stock's gap
 * (< NOISE_SETTLE_GAP_BPS, or NOISE_SETTLE_TIMEOUT_SEC) -> pause 3-10 min -> next chain -> ...
 *
 *   npm run noise                                     NOISE_MODE from the env files (default off = idle)
 *   NOISE_MODE=dry npm run noise -- --once            one simulated push per chain, sends nothing
 *   NOISE_MODE=live NOISE_UNTIL=2026-12-10T23:59:59+07:00 npm run noise      send swaps until then
 *
 * Off, or past NOISE_UNTIL, the process stays up idle, so Docker's `restart: unless-stopped` does not
 * restart it in a loop. Do not run script/PriceShock.s.sol while it is live: same wallet.
 */
import { formatEther } from "viem";
import { makePublicClient } from "../chain/clients";
import { buildNoiseConfig, loadNoiseEnv } from "../noise/config";
import { DEFAULT_SETTLE_POLL_SEC, DEFAULT_SKIP_RETRY_SEC, runNoiseCycle } from "../noise/cycle";
import { ChainNoise } from "../noise/trader";

const log = (line: string) => console.log(`[noise ${new Date().toISOString()}] ${line}`);

let stopping = false;
const wakers = new Set<() => void>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      wakers.delete(done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    wakers.add(done);
  });
}

function onSignal() {
  if (stopping) process.exit(130);
  stopping = true;
  log("stopping after the current push...");
  for (const wake of [...wakers]) wake();
}

/** Idle until a signal: used when off or past NOISE_UNTIL. */
async function idle(reason: string): Promise<void> {
  log(`idle: ${reason}`);
  while (!stopping) await sleep(3_600_000);
}

async function main() {
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);
  const once = process.argv.includes("--once");
  const config = buildNoiseConfig(loadNoiseEnv());
  const { env, account, until } = config;

  log(`EquityMesh noise trader | ${env.NOISE_MODE.toUpperCase()}${until ? ` | until ${until.toISOString()}` : ""}`);
  if (env.NOISE_MODE === "off" || !account) return idle("NOISE_MODE=off");
  log(
    `  wallet ${account.address} | push ${env.NOISE_MIN_PUSH_BPS}-${env.NOISE_MAX_PUSH_BPS} bps | then wait for the bot (gap < ${env.NOISE_SETTLE_GAP_BPS} bps, max ${env.NOISE_SETTLE_TIMEOUT_SEC}s) | pause ${env.NOISE_MIN_PAUSE_SEC}-${env.NOISE_MAX_PAUSE_SEC}s | gas cap ${env.NOISE_MAX_GAS_GWEI} gwei`,
  );
  log(`  reference price ${config.priceApiBaseUrl}`);
  for (const c of config.chains) {
    const eth = await makePublicClient(c).getBalance({ address: account.address }).then(formatEther, () => "?");
    log(`  ${c.name} (${c.chainId}): ${c.pools.map((p) => p.ticker).join(", ")} | ${eth} ETH | rpc ${new URL(c.rpcUrl).host}`);
  }
  if (until && Date.now() >= until.getTime()) return idle(`past NOISE_UNTIL (${until.toISOString()})`);

  const chains = config.chains.map((c) => new ChainNoise(c, config, log));
  // read-only: with NOISE_CHAINS=84532 the push happens on Base, but the bot closes it against the other chains
  const watched = config.watchChains.map((c) => new ChainNoise(c, config, log));

  /** widest gap between the stock's pools across every EVM chain, in bps (what the bot trades) */
  async function gapBps(ticker: string): Promise<number | null> {
    const prices = (await Promise.all(watched.map((c) => c.midPriceE8(ticker)))).filter((p): p is bigint => p !== null);
    if (prices.length < 2) return null;
    const lo = prices.reduce((a, b) => (a < b ? a : b));
    const hi = prices.reduce((a, b) => (a > b ? a : b));
    return Number(((hi - lo) * 10_000n) / lo);
  }

  await runNoiseCycle(
    {
      chains,
      gapBps,
      settings: {
        // --once: one push per chain back to back (a live push still waits for the bot)
        minPauseSec: once ? 0 : env.NOISE_MIN_PAUSE_SEC,
        maxPauseSec: once ? 0 : env.NOISE_MAX_PAUSE_SEC,
        settleGapBps: env.NOISE_SETTLE_GAP_BPS,
        settleTimeoutSec: env.NOISE_SETTLE_TIMEOUT_SEC,
        settlePollSec: DEFAULT_SETTLE_POLL_SEC,
        skipRetrySec: once ? 0 : DEFAULT_SKIP_RETRY_SEC,
      },
      sleep,
      now: Date.now,
      log,
      isStopping: () => stopping,
      until,
    },
    once ? chains.length : Number.POSITIVE_INFINITY,
  );
  if (!once && !stopping) await idle(`reached NOISE_UNTIL (${until!.toISOString()})`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
