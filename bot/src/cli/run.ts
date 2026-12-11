/**
 * EquityMesh bot: scheduler + CLI.
 *
 *   npm start                              loop every CYCLE_INTERVAL_SEC, dry run (default)
 *   npm run once                           a single cycle, dry run
 *   DRY_RUN=false npm start -- --live      loop and SEND transactions (both conditions required)
 *   npm start -- --resume                  close an open circuit breaker first (operator action)
 *
 * Every tick appends exactly one record to logs/cycles.jsonl and writes it to the shared SQLite
 * database (packages/db) for the API. Ctrl+C finishes the current cycle and exits; press it twice
 * to force-quit.
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseUnits } from "viem";
import { CircuitBreaker } from "../breaker/breaker";
import { EnsStatusPublisher, loadEnsStatusTarget } from "../ens/status";
import { builderCodeSuffix } from "../chain/builderCode";
import { makeMarketClients } from "../chain/clients";
import { describeConfig, describePriceSource, loadConfig } from "../config";
import type { Assets } from "../config/assets";
import { BOT_ROOT } from "../config/paths";
import { runCycle } from "../cycle";
import { Executor } from "../executor/executor";
import { printCycle } from "../log/console";
import { restartedMidCycleRecord, toCycleRecord } from "../log/cycleRecord";
import { openDbSink, type DbSink } from "../log/dbSink";
import { appendRecord, readRecentRecords, toRecentCycles } from "../log/jsonl";
import { openRouterComplete } from "../ai/model";
import { aiStrategy } from "../strategy/ai";
import { baselineStrategy } from "../strategy/baseline";
import type { Strategy } from "../strategy/types";
import { setAssetLabels } from "../util/format";

const LOG_FILE = path.join(BOT_ROOT, "logs", "cycles.jsonl");
const BREAKER_FILE = path.join(BOT_ROOT, "state", "breaker.json");
const MARKER_FILE = path.join(BOT_ROOT, "state", "cycle-in-progress.json");
const RECENT_CYCLES = 10;

async function main() {
  const args = new Set(process.argv.slice(2));
  const once = args.has("--once");
  const config = loadConfig();
  setAssetLabels(config.assets);
  const mode = config.env.DRY_RUN ? "DRY_RUN" : "LIVE";

  if (!config.env.DRY_RUN && !args.has("--live")) {
    throw new Error("DRY_RUN=false but --live was not passed. Refusing to send transactions.");
  }

  const markets = makeMarketClients(config.chains, config.markets, config.botAccount);
  const strategy = pickStrategy(config.env);
  // One executor for all stocks: it tracks in-flight transactions per chain.
  const executor = new Executor([], {
    policy: config.policy,
    dryRun: config.env.DRY_RUN,
    builderCodeSuffix: config.env.BUILDER_CODE ? builderCodeSuffix(config.env.BUILDER_CODE) : undefined,
  });
  const breaker = new CircuitBreaker(BREAKER_FILE, config.policy);

  // Startup banner
  const c = describeConfig(config);
  console.log("");
  console.log(`EquityMesh bot | ${mode} | strategy ${strategy.id} | ${once ? "single cycle" : `every ${config.env.CYCLE_INTERVAL_SEC}s`}`);
  console.log(`  bot ${c.bot}`);
  console.log(`  stocks ${c.stocks.join(", ")} / ${config.assets.quoteSymbol}`);
  for (const v of c.venues) console.log(`  ${v.name} (${v.chainId}) via ${v.rpcHost} | ${v.stocks.join(", ")}`);
  if (config.env.STRATEGY !== "baseline") {
    console.log(`  ai ${config.env.STRATEGY === "ai" ? "PRIMARY: the model's pick is the proposal" : "SHADOW: the baseline trades, the model's pick is only recorded"} | model ${config.env.OPENROUTER_MODEL} | max ${config.env.AI_MAX_QUOTE_IN} ${config.assets.quoteSymbol} per trade`);
  }
  console.log(`  price ${describePriceSource(config.env)}`);
  console.log(`  US market hours ${config.env.MARKET_HOURS === "enforce" ? "enforced (no trades while the US market is closed)" : "OFF (testnet demo mode)"}`);
  for (const w of config.warnings) console.log(`  note: ${w}`);
  console.log(`  log ${path.relative(process.cwd(), LOG_FILE)}`);
  const db = await openDbSink(config.env, LOG_FILE);
  console.log(`  db ${db ? db.label : config.env.DB_ENABLED ? "unavailable (see warning above)" : "off (DB_ENABLED=false)"}`);
  if (args.has("--live") && config.env.DRY_RUN) console.log("  note: --live ignored because DRY_RUN=true");

  if (args.has("--resume")) {
    if (breaker.isOpen()) console.log(`  breaker: resumed by operator (was OPEN: ${breaker.state.reason})`);
    if (breaker.state.pendingTx.length > 0) {
      console.log("  WARNING: resuming with unresolved transactions; check them on the explorers:");
      for (const p of breaker.state.pendingTx) console.log(`    chain ${p.chainId}: ${p.hash}`);
    }
    breaker.resume();
  } else if (breaker.isOpen()) {
    console.log(`  breaker: OPEN (${breaker.state.reason}) ${breaker.state.detail ?? ""}`);
    console.log("  monitoring only. Fix the cause, then restart with --resume.");
  }

  await recoverInterruptedCycle(strategy.id, mode, config.assets, db);

  // operator / AI control (docs/CONTROL_API.md): printed only when it changes
  const controlScope = { chainIds: config.chains.map((c) => c.chainId), tickers: config.markets.map((m) => m.ticker) };
  let lastControl = "";
  function announceControl(control: Awaited<ReturnType<NonNullable<typeof db>["control"]>>) {
    const parts: string[] = [];
    if (control) {
      for (const s of control.skippedChains) parts.push(`${config.chains.find((c) => c.chainId === s.chainId)?.name ?? s.chainId} ${s.why}`);
      for (const [t, v] of Object.entries(control.minNetProfit)) if (v !== config.env.MIN_NET_PROFIT) parts.push(`${t} min net ${v}`);
      for (const [t, bps] of Object.entries(control.minGapBps ?? {})) if (bps > 0) parts.push(`${t} min gap ${bps / 100}%`);
      parts.push(...control.ignored);
    }
    const line = parts.join("; ");
    if (line !== lastControl) console.log(`  control: ${line || "none (bot defaults)"}`);
    lastControl = line;
  }

  // ENS: the bot publishes its own status record (docs/ENS.md), between cycles, when ENS_STATUS=on
  let ensStatus: EnsStatusPublisher | null = null;
  if (config.env.ENS_STATUS === "on" && !once) {
    const target = loadEnsStatusTarget(config.botAccount.address);
    const vc = target ? markets.flatMap((m) => m.clients).find((c) => c.venue.chainId === target.chainId) : undefined;
    if (target && vc) {
      ensStatus = new EnsStatusPublisher({ target, publicClient: vc.publicClient, walletClient: vc.walletClient, intervalSec: config.env.ENS_STATUS_INTERVAL_SEC });
      console.log(`  ens: publishing ${target.key} on ${target.name} every ${config.env.ENS_STATUS_INTERVAL_SEC}s when it changes`);
    } else console.log("  ens: ENS_STATUS=on but ens/deployment.json has no delegated record for this bot; not publishing");
  }

  // Scheduler: no overlapping cycles; next tick is CYCLE_INTERVAL_SEC after the previous START.
  let stopping = false;
  let wake: (() => void) | null = null;
  const onSignal = () => {
    if (stopping) {
      console.log("\nforced exit");
      process.exit(130);
    }
    stopping = true;
    console.log("\nstopping after the current cycle (Ctrl+C again to force)...");
    wake?.();
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  do {
    const started = Date.now();
    await tick();
    if (once || stopping) break;
    const waitMs = Math.max(0, started + config.env.CYCLE_INTERVAL_SEC * 1000 - Date.now());
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, waitMs);
      wake = () => {
        clearTimeout(timer);
        resolve();
      };
    });
    wake = null;
  } while (!stopping);
  db?.close();

  async function tick() {
    const cycleId = randomUUID();
    writeMarker(cycleId);
    const recentCycles = toRecentCycles(readRecentRecords(LOG_FILE, RECENT_CYCLES));
    const control = (await db?.control(controlScope, config.env.MIN_NET_PROFIT)) ?? null;
    announceControl(control);
    const result = await runCycle({ config, markets, strategy, executor, breaker, control, recentCycles });
    breaker.record(result);
    const record = toCycleRecord(result, cycleId, breaker.state, config.assets);
    appendRecord(LOG_FILE, record);
    printCycle(result, cycleId, breaker.state, once);
    await db?.record(record, result.snapshots.length > 0 ? result.snapshots : result.snapshot ? [result.snapshot] : []);
    rmSync(MARKER_FILE, { force: true });
    if (ensStatus) {
      const stats = (await db?.recentStats()) ?? null;
      await ensStatus.maybePublish({
        mode,
        chains: control?.activeChainIds ?? controlScope.chainIds,
        lastOutcome: result.outcome,
        lastTrade: stats?.lastTrade ?? null,
        realizedNet24h: stats?.realizedNet24h ?? null,
        trades24h: stats?.trades24h ?? null,
      });
    }
    if (["FAILED", "PARTIAL", "HALTED"].includes(result.outcome)) process.exitCode = 1;
  }
}

/** STRATEGY=baseline (default) | ai-shadow | ai (docs/AI_SELECTOR.md). The AI modes need an OpenRouter key. */
function pickStrategy(env: ReturnType<typeof loadConfig>["env"]): Strategy {
  if (env.STRATEGY === "baseline") return baselineStrategy;
  if (!env.OPENROUTER_API_KEY) {
    throw new Error(`STRATEGY=${env.STRATEGY} needs OPENROUTER_API_KEY. Set it, or use STRATEGY=baseline.`);
  }
  return aiStrategy({
    complete: openRouterComplete({ apiKey: env.OPENROUTER_API_KEY, model: env.OPENROUTER_MODEL, baseUrl: env.OPENROUTER_BASE_URL, timeoutMs: env.AI_TIMEOUT_MS }),
    model: env.OPENROUTER_MODEL,
    mode: env.STRATEGY,
    maxCandidates: env.AI_MAX_CANDIDATES,
    maxQuoteIn: parseUnits(env.AI_MAX_QUOTE_IN, 6),
    maxCallsPerHour: env.AI_MAX_CALLS_PER_HOUR,
    focusChainId: env.AI_FOCUS_CHAIN_ID ?? null,
  });
}

function writeMarker(cycleId: string) {
  mkdirSync(path.dirname(MARKER_FILE), { recursive: true });
  writeFileSync(MARKER_FILE, JSON.stringify({ cycleId, startedAt: new Date().toISOString() }));
}

/** A marker left behind means the previous process died mid-cycle (BOT_SPEC 2.1). */
async function recoverInterruptedCycle(strategyId: string, mode: "DRY_RUN" | "LIVE", assets: Assets, db: DbSink | null) {
  if (!existsSync(MARKER_FILE)) return;
  try {
    const { cycleId, startedAt } = JSON.parse(readFileSync(MARKER_FILE, "utf8")) as { cycleId: string; startedAt: string };
    const record = restartedMidCycleRecord(cycleId, startedAt, strategyId, mode, assets);
    appendRecord(LOG_FILE, record);
    await db?.record(record, []);
    console.log(`  previous run stopped mid-cycle (${cycleId.slice(0, 8)}); logged BOT_RESTARTED_MID_CYCLE. Check every chain for bot transactions.`);
  } finally {
    rmSync(MARKER_FILE, { force: true });
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
