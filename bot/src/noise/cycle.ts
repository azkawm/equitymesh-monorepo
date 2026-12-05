import { randomInt } from "./plan";

/**
 * The noise cycle: ONE push at a time, chains in turn, and the bot gets to finish before the next one.
 *
 *   push (chain A) -> wait until the bot closed that stock's gap (or timeout) -> pause -> push (chain B) -> ...
 *
 * So a noise swap never lands on a pool while the bot is trading it (its legs would fail their min-out
 * and count towards the circuit breaker), and every push shows up next to the bot's answer.
 * The noise only READS the pools to see that the bot is done; it never talks to the bot.
 */

export type PushOutcome =
  | { kind: "sent"; ticker: string } // a confirmed swap: wait for the bot
  | { kind: "simulated"; ticker: string } // NOISE_MODE=dry: nothing to wait for
  | { kind: "skipped" }; // gas, balance, price age, RPC error, ...

export interface CycleChain {
  name: string;
  tick(): Promise<PushOutcome>;
}

export interface CycleSettings {
  /** pause after a push (and the bot's answer), random in [min, max] */
  minPauseSec: number;
  maxPauseSec: number;
  /** the bot is done once the stock's gap across chains is below this */
  settleGapBps: number;
  /** ... or once this much time has passed (bot DRY_RUN, breaker open, gas too high) */
  settleTimeoutSec: number;
  settlePollSec: number;
  /** wait after a skipped push before trying the next chain */
  skipRetrySec: number;
}

export const DEFAULT_SETTLE_POLL_SEC = 20;
export const DEFAULT_SKIP_RETRY_SEC = 60;

export interface CycleDeps {
  chains: CycleChain[];
  /** widest gap between the stock's pools across chains, in bps; null when a read failed */
  gapBps(ticker: string): Promise<number | null>;
  settings: CycleSettings;
  sleep(ms: number): Promise<void>;
  now(): number;
  log(line: string): void;
  rand?: () => number;
  isStopping(): boolean;
  until: Date | null;
}

/** Waits until the bot has closed `ticker`'s gap. Returns true when it did, false on timeout / stop. */
export async function waitForBot(d: CycleDeps, ticker: string, pushedOn: string): Promise<boolean> {
  const { settleGapBps, settleTimeoutSec, settlePollSec } = d.settings;
  const start = d.now();
  let gap: number | null = null;
  while (!d.isStopping()) {
    await d.sleep(settlePollSec * 1000);
    if (d.isStopping()) break;
    gap = await d.gapBps(ticker).catch(() => null);
    const waited = Math.round((d.now() - start) / 1000);
    if (gap !== null && gap < settleGapBps) {
      d.log(`${pushedOn} ${ticker} | bot closed the gap in ${waited}s (now ${gap} bps)`);
      return true;
    }
    if (waited >= settleTimeoutSec) {
      d.log(`${pushedOn} ${ticker} | gap still ${gap ?? "unknown"} bps after ${waited}s: moving on (is the bot LIVE?)`);
      return false;
    }
  }
  return false;
}

const pastUntil = (d: CycleDeps) => d.until !== null && d.now() >= d.until.getTime();

/** Runs the cycle until stopped or NOISE_UNTIL. `maxPushes` limits attempts (tests, --once). */
export async function runNoiseCycle(d: CycleDeps, maxPushes = Number.POSITIVE_INFINITY): Promise<void> {
  if (d.chains.length === 0) return;
  const rand = d.rand ?? Math.random;
  for (let i = 0; i < maxPushes && !d.isStopping() && !pastUntil(d); i++) {
    const chain = d.chains[i % d.chains.length]!;
    const outcome = await chain.tick();
    if (outcome.kind === "sent") await waitForBot(d, outcome.ticker, chain.name);
    if (d.isStopping() || i + 1 >= maxPushes) break;
    const pauseSec =
      outcome.kind === "skipped" ? d.settings.skipRetrySec : randomInt(d.settings.minPauseSec, d.settings.maxPauseSec, rand);
    await d.sleep(pauseSec * 1000);
  }
}
