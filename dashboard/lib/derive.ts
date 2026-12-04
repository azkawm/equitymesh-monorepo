// Operator metrics, derived from cycle records exactly as docs/BOT_SPEC.md §2.4 lists them.
import { chainName } from "./deployments";
import type { CycleRecord } from "./types/cycle-record";

export type Summary = {
  cycles: number;
  opportunities: number; // proposal.action === "ARBITRAGE"
  approved: number;
  rejectionsByReason: { reasonCode: string; count: number }[];
  live: { executed: number; partial: number; failed: number };
  estimatedNet: bigint; // over LIVE EXECUTED cycles
  realizedNet: bigint;
  medianDecisionMs: number | null; // monitor + strategy + risk
  gap: { cycleId: string; ticker: string; beforeBps: number; afterBps: number }[];
};

const EXECUTION_FAILURES = new Set(["BOTH_LEGS_FAILED", "LEG_SIMULATION_FAILED", "EXECUTION_ERROR"]);

export function summarize(records: CycleRecord[]): Summary {
  const rejections = new Map<string, number>();
  const decisions: number[] = [];
  const s: Summary = {
    cycles: records.length,
    opportunities: 0,
    approved: 0,
    rejectionsByReason: [],
    live: { executed: 0, partial: 0, failed: 0 },
    estimatedNet: 0n,
    realizedNet: 0n,
    medianDecisionMs: null,
    gap: [],
  };

  for (const r of records) {
    if (r.proposal?.action === "ARBITRAGE") s.opportunities++;
    if (r.risk?.approved) s.approved++;
    if (r.risk && !r.risk.approved) rejections.set(r.risk.reasonCode, (rejections.get(r.risk.reasonCode) ?? 0) + 1);
    if (r.risk) decisions.push(r.timings.monitorMs + r.timings.strategyMs + (r.timings.riskMs ?? 0));

    if (r.mode === "LIVE") {
      if (r.outcome === "EXECUTED") s.live.executed++;
      if (r.outcome === "PARTIAL") s.live.partial++;
      if (r.outcome === "FAILED" && EXECUTION_FAILURES.has(r.reasonCode)) s.live.failed++;
      if (r.outcome === "EXECUTED" && r.costs.estimated && r.costs.actual) {
        s.estimatedNet += BigInt(r.costs.estimated.net);
        s.realizedNet += BigInt(r.costs.actual.net);
      }
    }
    if (r.outcome === "EXECUTED" && r.market?.gapBps != null && r.execution?.gapAfterBps != null) {
      s.gap.push({ cycleId: r.cycleId, ticker: r.ticker ?? "", beforeBps: r.market.gapBps, afterBps: r.execution.gapAfterBps });
    }
  }

  s.rejectionsByReason = [...rejections.entries()].map(([reasonCode, count]) => ({ reasonCode, count })).sort((a, b) => b.count - a.count);
  if (decisions.length) {
    const sorted = decisions.sort((a, b) => a - b);
    s.medianDecisionMs = sorted[Math.floor(sorted.length / 2)];
  }
  return s;
}

export type Attention = { kind: "breaker" | "exposure" | "error"; title: string; detail: string; cycleId: string | null };

/** What an operator has to act on now, newest first. Empty means nothing. */
export function needsAttention(records: CycleRecord[]): Attention[] {
  const items: Attention[] = [];
  const latest = records.at(-1);
  if (latest?.breaker.open) {
    const cause = [...records].reverse().find((r) => r.outcome === "PARTIAL" || (r.outcome === "HALTED" && r.reasonCode === "LEG_TIMEOUT_UNRESOLVED"));
    items.push({
      kind: "breaker",
      title: `Circuit breaker open: ${latest.breaker.reason ?? "unknown reason"}`,
      detail: "New trades are paused; the bot keeps monitoring. Resume is manual: npm start -- --resume.",
      cycleId: cause?.cycleId ?? latest.cycleId,
    });
  }
  const partial = [...records].reverse().find((r) => r.outcome === "PARTIAL");
  if (partial && latest?.breaker.open) {
    const confirmed = partial.execution?.legs.find((l) => l.status === "CONFIRMED");
    items.push({
      kind: "exposure",
      title: `One-sided ${partial.ticker} position from ${partial.cycleId}`,
      detail: confirmed
        ? `${confirmed.side === "BUY" ? "Long" : "Short"} ${partial.ticker} on ${chainName(confirmed.chainId)}; no automatic unwind. Decide: retry, unwind or hold.`
        : "One leg did not settle.",
      cycleId: partial.cycleId,
    });
  }
  return items;
}
