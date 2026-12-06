import type { EffectiveControl } from "@equitymesh/db";
import { parseUnits } from "viem";
import type { MarketClients, VenueClients } from "./chain/clients";
import { describeRevert } from "./chain/errors";
import { makeQuoteFn } from "./chain/quoter";
import type { Config } from "./config";
import { QUOTE_DECIMALS } from "./config/assets";
import type { Policy } from "./config/policy";
import type { Executor, ExecutionResult } from "./executor/executor";
import { usMarketSession, type SessionInfo } from "./market/usSession";
import { readHookState, takeSnapshot } from "./monitor/monitor";
import type { MarketSnapshot } from "./monitor/types";
import { evaluateProposal, type RiskVerdict } from "./risk/riskEngine";
import { buildContext, type Proposal, type Strategy, type StrategyContext } from "./strategy/types";

/**
 * One monitoring cycle over every stock (market): snapshot all markets -> breaker / market-hours gate
 * -> strategy + risk engine per market -> execute AT MOST ONE trade, the approved proposal with the
 * best estimated net. Always returns a result (errors are captured, never thrown), so every tick can
 * be logged.
 */

export type CycleOutcome =
  | "NO_ACTION"
  | "WAIT"
  | "REJECTED"
  | "STALE"
  | "SIMULATED" // DRY_RUN: approved and both legs simulated OK, nothing sent
  | "SKIPPED" // a previous transaction is still pending on one of the chains
  | "EXECUTED"
  | "PARTIAL"
  | "FAILED"
  | "HALTED";

export type ErrorStage = "MONITOR" | "STRATEGY" | "RISK" | "EXECUTION";

/** Per-stock result of the strategy + risk stage. */
export interface MarketEvaluation {
  ticker: string;
  snapshot: MarketSnapshot;
  proposal: Proposal | null;
  verdict: RiskVerdict | null;
  /** NO_ACTION, WAIT, REJECTED, FAILED (price / strategy / risk error) or APPROVED (eligible to execute). */
  status: "NO_ACTION" | "WAIT" | "REJECTED" | "FAILED" | "APPROVED";
  reasonCode: string;
}

export interface CycleResult {
  startedAt: Date;
  finishedAt: Date;
  mode: "DRY_RUN" | "LIVE";
  strategyId: string;
  outcome: CycleOutcome;
  reasonCode: string;
  /** US market session at the start of the cycle (always computed; enforced only with MARKET_HOURS=enforce). */
  session: SessionInfo | null;
  /** Stock the outcome refers to (traded / rejected / waited on); null when no market stood out. */
  ticker: string | null;
  /** Snapshot of `ticker`'s market (else the market with the widest gap), for the log header. */
  snapshot: MarketSnapshot | null;
  /** Every market read this cycle (inventory, per-stock summaries). */
  snapshots: MarketSnapshot[];
  /** Strategy + risk result per stock (empty when the cycle stopped before the strategy). */
  evaluations: MarketEvaluation[];
  proposal: Proposal | null;
  verdict: RiskVerdict | null;
  execution: ExecutionResult | null;
  /** Second snapshot of the traded market after any transaction was sent: inventory after + gap after. */
  postSnapshot: MarketSnapshot | null;
  timings: { monitorMs: number; strategyMs: number; riskMs: number | null; executionMs: number | null };
  errors: { stage: ErrorStage; message: string }[];
}

export interface CycleDeps {
  config: Config;
  markets: MarketClients[];
  strategy: Strategy;
  executor: Executor;
  /** When open, the cycle only monitors (outcome HALTED / CIRCUIT_BREAKER_OPEN). */
  breaker?: { isOpen(): boolean };
  /**
   * Operator / AI control for this cycle (packages/db control.ts): chains to leave out and a stricter
   * minimum net profit per stock. Absent = the bot's own defaults.
   */
  control?: EffectiveControl | null;
  /** Last N cycle summaries from cycles.jsonl, passed to the strategy as context. */
  recentCycles?: StrategyContext["recentCycles"];
  /** Clock (tests). */
  now?: () => Date;
}

export function hookStateReader(clients: VenueClients[]) {
  return (chainId: number) => {
    const vc = clients.find((c) => c.venue.chainId === chainId);
    if (!vc) throw new Error(`no venue for chain ${chainId}`);
    return readHookState(vc);
  };
}

const EXECUTION_OUTCOME: Record<ExecutionResult["outcome"], CycleOutcome> = {
  SIMULATED: "SIMULATED",
  EXECUTED: "EXECUTED",
  PARTIAL: "PARTIAL",
  FAILED: "FAILED",
  STALE: "STALE",
  TIMEOUT: "HALTED",
  SKIPPED: "SKIPPED",
};

export function snapshotMarkets(config: Config, markets: MarketClients[]): Promise<MarketSnapshot[]> {
  return Promise.all(
    markets.map((m) =>
      takeSnapshot(m.clients, config.botAccount.address, config.env.REFERENCE_CHAIN_ID, m.config.priceSource, {
        ticker: m.ticker,
        stockSymbol: m.stockSymbol,
      }),
    ),
  );
}

/** Markets without the venues control leaves out (paused / not in focus): they are neither read nor traded. */
export function activeMarkets(markets: MarketClients[], control: EffectiveControl | null | undefined): MarketClients[] {
  if (!control || control.skippedChains.length === 0) return markets;
  const active = new Set(control.activeChainIds);
  return markets.map((m) => ({ ...m, clients: m.clients.filter((c) => active.has(c.venue.chainId)) }));
}

/**
 * The policy for one stock: control can only RAISE the minimum net profit (never below the bot's own
 * setting), and nothing else in the policy can be changed from outside.
 */
export function policyFor(policy: Readonly<Policy>, ticker: string, control: EffectiveControl | null | undefined): Readonly<Policy> {
  const raw = control?.minNetProfit[ticker];
  if (raw === undefined || !/^\d+(\.\d{1,6})?$/.test(raw)) return policy;
  const wanted = parseUnits(raw, QUOTE_DECIMALS);
  return wanted > policy.minNetProfit ? { ...policy, minNetProfit: wanted } : policy;
}

/** Control's minimum gap for one stock, in basis points; 0 = no extra rule. */
export function minGapFor(ticker: string, control: EffectiveControl | null | undefined): number {
  const v = control?.minGapBps?.[ticker];
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : 0;
}

export async function runCycle({ config, markets: allMarkets, strategy, executor, breaker, control = null, recentCycles = [], now = () => new Date() }: CycleDeps): Promise<CycleResult> {
  const markets = activeMarkets(allMarkets, control);
  const startedAt = now();
  const r: CycleResult = {
    startedAt,
    finishedAt: startedAt,
    mode: config.env.DRY_RUN ? "DRY_RUN" : "LIVE",
    strategyId: strategy.id,
    outcome: "FAILED",
    reasonCode: "RPC_ERROR",
    session: null,
    ticker: null,
    snapshot: null,
    snapshots: [],
    evaluations: [],
    proposal: null,
    verdict: null,
    execution: null,
    postSnapshot: null,
    timings: { monitorMs: 0, strategyMs: 0, riskMs: null, executionMs: null },
    errors: [],
  };
  const done = () => ((r.finishedAt = now()), r);

  // 1. Monitor (all markets in parallel)
  let t = Date.now();
  r.snapshots = await snapshotMarkets(config, markets);
  r.timings.monitorMs = Date.now() - t;
  r.snapshot = widestGap(r.snapshots);
  const seen = new Set<string>();
  for (const s of r.snapshots) {
    for (const e of s.errors) {
      const msg = `${e.name}: ${e.message}`;
      if (!seen.has(msg)) r.errors.push({ stage: "MONITOR", message: msg }), seen.add(msg);
    }
  }
  if (r.snapshots.every((s) => s.venues.length === 0)) return done();
  if (breaker?.isOpen()) {
    r.outcome = "HALTED";
    r.reasonCode = "CIRCUIT_BREAKER_OPEN";
    return done();
  }

  // 2. US market hours
  r.session = usMarketSession(startedAt);
  if (config.env.MARKET_HOURS === "enforce" && r.session.state === "CLOSED") {
    r.outcome = "NO_ACTION";
    r.reasonCode = "MARKET_CLOSED";
    return done();
  }

  // 3. Strategy + risk engine per market
  const byTicker = new Map(markets.map((m) => [m.ticker, m]));
  t = Date.now();
  r.evaluations = await Promise.all(
    r.snapshots.map((s) => evaluateMarket(s, byTicker.get(s.ticker)!, {
        config,
        strategy,
        recentCycles,
        session: r.session!,
        errors: r.errors,
        policy: policyFor(config.policy, s.ticker, control),
        minGapBps: minGapFor(s.ticker, control),
      })),
  );
  r.timings.strategyMs = Date.now() - t;

  // 4. Pick the market the outcome refers to and execute at most one trade.
  const chosen = choose(r.evaluations);
  if (chosen) {
    r.ticker = chosen.ticker;
    r.snapshot = chosen.snapshot;
    r.proposal = chosen.proposal;
    r.verdict = chosen.verdict;
  }
  if (!chosen || chosen.status !== "APPROVED") {
    const o = overallOutcome(r.evaluations, chosen);
    r.outcome = o.outcome;
    r.reasonCode = o.reasonCode;
    return done();
  }

  const m = byTicker.get(chosen.ticker)!;
  t = Date.now();
  try {
    r.execution = await executor.execute(chosen.verdict!, chosen.snapshot, { clients: m.clients, readHookState: hookStateReader(m.clients) });
    r.outcome = EXECUTION_OUTCOME[r.execution.outcome];
    r.reasonCode = r.execution.reasonCode;
  } catch (err) {
    r.errors.push({ stage: "EXECUTION", message: `${chosen.ticker}: ${describeRevert(err)}` });
    r.reasonCode = "EXECUTION_ERROR";
  } finally {
    r.timings.executionMs = Date.now() - t;
  }

  // 5. After any transaction was sent: re-read the traded market (inventory after, gap after).
  if (r.execution?.legs.some((l) => l.txHash !== null)) {
    try {
      r.postSnapshot = await takeSnapshot(m.clients, config.botAccount.address, config.env.REFERENCE_CHAIN_ID, m.config.priceSource, {
        ticker: m.ticker,
        stockSymbol: m.stockSymbol,
      });
    } catch (err) {
      r.errors.push({ stage: "MONITOR", message: `post-trade snapshot: ${describeRevert(err)}` });
    }
  }
  return done();
}

async function evaluateMarket(
  snapshot: MarketSnapshot,
  m: MarketClients,
  deps: {
    config: Config;
    strategy: Strategy;
    recentCycles: StrategyContext["recentCycles"];
    session: SessionInfo;
    errors: CycleResult["errors"];
    /** this stock's policy (the bot's, with control's stricter minimum net profit if any) */
    policy: Readonly<Policy>;
    /** control's minimum gap for this stock (bps); 0 = none */
    minGapBps: number;
  },
): Promise<MarketEvaluation> {
  const { strategy, errors, policy } = deps;
  const ev: MarketEvaluation = { ticker: snapshot.ticker, snapshot, proposal: null, verdict: null, status: "FAILED", reasonCode: "RPC_ERROR" };
  const fail = (stage: ErrorStage, reasonCode: string, message: string) => {
    errors.push({ stage, message: `${snapshot.ticker}: ${message}` });
    ev.reasonCode = reasonCode;
    return ev;
  };

  if (snapshot.venues.length === 0) return ev;
  if (snapshot.priceError !== null) {
    // No trustworthy reference price: this stock trades nothing. Not an execution failure (breaker ignores it).
    const msg = snapshot.priceError.startsWith("price API") ? snapshot.priceError : `price API: ${snapshot.priceError}`;
    return fail("MONITOR", "PRICE_SOURCE_ERROR", msg);
  }
  // operator / AI minimum gap: below it the stock is not considered this cycle (no strategy, no quotes)
  if (deps.minGapBps > 0 && snapshot.gapBps !== null && snapshot.gapBps < deps.minGapBps) {
    ev.status = "NO_ACTION";
    ev.reasonCode = "BELOW_MIN_GAP";
    return ev;
  }

  const quote = makeQuoteFn(m.clients);
  try {
    ev.proposal = await strategy.propose({
      market: snapshot,
      policy,
      context: buildContext(snapshot, deps.session.state, deps.recentCycles),
      quote,
    });
  } catch (err) {
    return fail("STRATEGY", "STRATEGY_ERROR", describeRevert(err));
  }
  if (ev.proposal.action !== "ARBITRAGE") {
    ev.status = ev.proposal.action === "WAIT" ? "WAIT" : "NO_ACTION";
    ev.reasonCode = ev.proposal.reasonCode;
    return ev;
  }

  try {
    ev.verdict = await evaluateProposal(ev.proposal, snapshot, policy, { quote, readHookState: hookStateReader(m.clients) });
  } catch (err) {
    return fail("RISK", "RISK_ERROR", describeRevert(err));
  }
  ev.status = ev.verdict.approved ? "APPROVED" : "REJECTED";
  ev.reasonCode = ev.verdict.reasonCode;
  return ev;
}

/**
 * The market the cycle outcome refers to: the approved one with the best estimated net; else the
 * rejected one with the largest quoted gross (the "near miss"); else a WAIT; else none.
 */
export function choose(evals: MarketEvaluation[]): MarketEvaluation | null {
  const approved = evals.filter((e) => e.status === "APPROVED" && e.verdict?.approved);
  if (approved.length > 0) {
    return approved.reduce((a, b) => (netOf(b) > netOf(a) ? b : a));
  }
  const rejected = evals.filter((e) => e.status === "REJECTED");
  if (rejected.length > 0) {
    return rejected.reduce((a, b) => ((b.proposal?.expectedGross ?? 0n) > (a.proposal?.expectedGross ?? 0n) ? b : a));
  }
  return evals.find((e) => e.status === "WAIT") ?? null;
}

const netOf = (e: MarketEvaluation) => (e.verdict?.approved ? e.verdict.estimated.net : -(2n ** 255n));

/** Outcome when nothing is executed. All markets failing (e.g. price API down) -> FAILED with that reason. */
function overallOutcome(evals: MarketEvaluation[], chosen: MarketEvaluation | null): { outcome: CycleOutcome; reasonCode: string } {
  if (chosen?.status === "REJECTED") return { outcome: "REJECTED", reasonCode: chosen.reasonCode };
  if (chosen?.status === "WAIT") return { outcome: "WAIT", reasonCode: chosen.reasonCode };
  const ok = evals.filter((e) => e.status !== "FAILED");
  if (ok.length === 0) return { outcome: "FAILED", reasonCode: evals[0]?.reasonCode ?? "RPC_ERROR" };
  const reasons = [...new Set(ok.map((e) => e.reasonCode))];
  return { outcome: "NO_ACTION", reasonCode: reasons.length === 1 ? reasons[0]! : "NO_OPPORTUNITY" };
}

function widestGap(snapshots: MarketSnapshot[]): MarketSnapshot | null {
  if (snapshots.length === 0) return null;
  return snapshots.reduce((a, b) => ((b.gapBps ?? -1) > (a.gapBps ?? -1) ? b : a));
}
