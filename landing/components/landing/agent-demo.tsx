"use client";

import { Play, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Metric } from "@/components/ui/metric";
import { SectionHeading } from "@/components/ui/section-heading";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { TechnicalLabel } from "@/components/ui/technical-label";
import { TerminalPanel } from "@/components/ui/terminal-panel";
import { pct, pctFloor, signedUsd, usd } from "@/lib/demo/amm";
import {
  BUY_VENUE,
  buildScenarios,
  DEMO_INPUTS,
  SCENARIO_ORDER,
  SELL_VENUE,
  STEP_MS,
  type LogTone,
  type Scenario,
  type ScenarioId,
} from "@/lib/demo/scenarios";
import { PHASE_LABEL, type Phase } from "@/lib/demo/state-machine";
import { demo } from "@/lib/landing-content";

const TONE: Record<LogTone, { tag: string; cls: string }> = {
  info: { tag: "info", cls: "text-muted" },
  pass: { tag: " ok ", cls: "text-success" },
  warn: { tag: "warn", cls: "text-warning" },
  fail: { tag: "fail", cls: "text-danger" },
};

export function AgentDemo() {
  const scenarios = useMemo(() => buildScenarios(), []);
  const [scenarioId, setScenarioId] = useState<ScenarioId>("profitable");
  const [printed, setPrinted] = useState(0);
  const [running, setRunning] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const timers = useRef<number[]>([]);

  const scenario = scenarios[scenarioId];
  const lines = scenario.steps.slice(0, printed);
  const phase: Phase = lines.at(-1)?.phase ?? "idle";
  const finished = printed === scenario.steps.length;
  const policyRevealed = lines.some((l) => l.revealsPolicy);

  const clearTimers = useCallback(() => {
    timers.current.forEach((t) => window.clearTimeout(t));
    timers.current = [];
  }, []);

  useEffect(() => clearTimers, [clearTimers]);

  const reset = useCallback(
    (message = "Runtime reset to idle.") => {
      clearTimers();
      setPrinted(0);
      setRunning(false);
      setAnnouncement(message);
    },
    [clearTimers],
  );

  const run = () => {
    if (running) return; // one run at a time
    clearTimers();
    setPrinted(0);
    const steps = scenario.steps;

    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      setPrinted(steps.length);
      setAnnouncement(steps.at(-1)?.announce ?? "");
      return;
    }

    setRunning(true);
    steps.forEach((step, i) => {
      const t = window.setTimeout(
        () => {
          setPrinted(i + 1);
          if (step.announce) setAnnouncement(step.announce);
          if (i === steps.length - 1) setRunning(false);
        },
        (i + 1) * STEP_MS,
      );
      timers.current.push(t);
    });
  };

  const selectScenario = (id: ScenarioId) => {
    if (id === scenarioId) return;
    setScenarioId(id);
    reset(`${scenarios[id].label} scenario selected. Press Run scenario to start.`);
  };

  return (
    <section id="demo" aria-labelledby="demo-title" className="mx-auto max-w-[80rem] px-6 pb-12 pt-20 lg:px-16 lg:pt-36">
      <div className="grid gap-8 lg:grid-cols-12">
        <SectionHeading id="demo" eyebrow={demo.eyebrow} title={demo.title} className="lg:col-span-7">
          <p>{demo.body}</p>
        </SectionHeading>
        <p className="self-end text-sm text-muted lg:col-span-4 lg:col-start-9">{demo.disclaimer}</p>
      </div>

      <TerminalPanel
        title="equitymesh / agent-runtime"
        labelledBy="demo-title"
        className="mt-12"
        badge={<span className="font-mono text-xs font-medium uppercase tracking-[0.06em] text-warning">Simulation</span>}
      >
        {/* controls */}
        <div className="flex flex-col gap-4 border-b border-border p-4 md:flex-row md:items-end md:justify-between">
          <fieldset>
            <legend className="mb-2 font-mono text-xs text-muted">Scenario</legend>
            <div className="flex flex-wrap gap-2">
              {SCENARIO_ORDER.map((id) => (
                <label
                  key={id}
                  className={`press inline-flex min-h-11 cursor-pointer items-center rounded-[4px] border px-3.5 text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-signal ${
                    scenarioId === id ? "border-signal bg-surface-raised text-text" : "border-border-strong text-muted hover:text-text"
                  }`}
                >
                  <input
                    type="radio"
                    name="scenario"
                    value={id}
                    checked={scenarioId === id}
                    onChange={() => selectScenario(id)}
                    className="sr-only"
                  />
                  {scenarios[id].label}
                </label>
              ))}
            </div>
          </fieldset>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={run}
              disabled={running}
              className="press inline-flex min-h-11 items-center gap-2 rounded-[4px] bg-primary px-4 text-sm font-medium text-canvas hover:bg-[#7aa5ff] disabled:cursor-wait disabled:bg-surface-raised disabled:text-muted"
            >
              <Play aria-hidden="true" size={15} />
              {running ? "Running…" : finished ? "Run Again" : "Run Scenario"}
            </button>
            <button
              type="button"
              onClick={() => reset()}
              disabled={printed === 0 && !running}
              className="press inline-flex min-h-11 items-center gap-2 rounded-[4px] border border-border-strong px-4 text-sm text-text hover:border-text disabled:cursor-not-allowed disabled:text-muted"
            >
              <RotateCcw aria-hidden="true" size={15} />
              Reset
            </button>
          </div>
        </div>

        <p className="border-b border-border px-4 py-3 text-sm text-muted">{scenario.summary}</p>

        <PhaseRail phase={phase} progress={printed / scenario.steps.length} />

        {/* min height holds the tallest finished scenario, so a run never shifts the page below */}
        <div className="grid lg:min-h-[54rem] lg:grid-cols-[3fr_2fr]">
          {/* trace */}
          <div className="min-w-0 border-b border-border p-4 lg:border-b-0 lg:border-r lg:p-6">
            <TechnicalLabel className="mb-4">Execution Trace</TechnicalLabel>
            {printed === 0 && !running ? (
              <>
                <p className="font-mono text-sm text-text">{demo.idle}</p>
                <p className="mt-6 font-mono text-xs text-muted">{demo.sequenceLabel}</p>
                <ol className="mt-3 space-y-2 font-mono text-[0.8125rem] text-muted">
                  {demo.sequence.map((s, i) => (
                    <li key={s} className="flex gap-3">
                      <span className="tabular">{String(i + 1).padStart(2, "0")}</span>
                      {s}
                    </li>
                  ))}
                </ol>
                <p className="mt-6 max-w-[28rem] text-sm text-muted">
                  Stale reference stops at the policy gate. Partial execution stops after one leg.
                </p>
              </>
            ) : (
              <ol className="space-y-3 font-mono text-[0.8125rem] leading-relaxed">
                {lines.map((line, i) => (
                  <li key={i} className="line-in grid grid-cols-[auto_1fr] gap-x-2 sm:grid-cols-[3.75rem_3rem_1fr]">
                    <span className="text-muted tabular">T+{(((i + 1) * STEP_MS) / 1000).toFixed(1)}s</span>
                    <span className={`whitespace-pre ${TONE[line.tone].cls}`}>[{TONE[line.tone].tag}]</span>
                    <span className="col-span-2 min-w-0 break-words sm:col-span-1">
                      <span className="text-text">{line.text}</span>
                      {line.detail ? <span className="block text-muted">{line.detail}</span> : null}
                    </span>
                  </li>
                ))}
                {running && (
                  <li className="text-muted">
                    <span className="animate-pulse motion-reduce:animate-none">▍</span> waiting for next event
                  </li>
                )}
              </ol>
            )}
          </div>

          {/* metrics + policy + result */}
          <div className="min-w-0 divide-y divide-border">
            <div className="p-4 lg:p-6">
              <TechnicalLabel className="mb-2">Market</TechnicalLabel>
              <dl>
                <Metric label={`${BUY_VENUE} Spot`} value={usd(scenario.outcome.kind === "completed" && finished ? scenario.outcome.trade.buySpotAfter : DEMO_INPUTS.buyPool.quote / DEMO_INPUTS.buyPool.stock)} />
                <Metric label={`${SELL_VENUE} Spot`} value={usd(scenario.outcome.kind === "completed" && finished ? scenario.outcome.trade.sellSpotAfter : DEMO_INPUTS.sellPool.quote / DEMO_INPUTS.sellPool.stock)} />
                <Metric
                  label="Reference"
                  value={usd(DEMO_INPUTS.reference)}
                  hint={`age ${scenario.referenceAgeSec}s`}
                  tone={scenario.id === "stale" ? "warning" : "default"}
                />
              </dl>
            </div>

            <div className="p-4 lg:p-6">
              <TechnicalLabel className="mb-2">Policy</TechnicalLabel>
              <ul>
                {scenario.policy.map((c) => (
                  <li key={c.id} className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
                    <span className="text-text">{c.name}</span>
                    {/* keyed so the resolved status swaps in rather than recoloring in place */}
                    <StatusIndicator
                      key={policyRevealed ? c.status : "pending"}
                      status={policyRevealed ? c.status : "pending"}
                      className={policyRevealed ? "line-in" : ""}
                    />
                  </li>
                ))}
              </ul>
            </div>

            <div className="p-4 lg:p-6">
              <TechnicalLabel className="mb-2">Result</TechnicalLabel>
              {finished ? (
                <div key={scenario.id} className="swap-in">
                  <Result scenario={scenario} />
                </div>
              ) :<p className="py-2 text-sm text-muted">{running ? "Waiting for the runtime to finish." : "No result yet."}</p>}
            </div>
          </div>
        </div>
      </TerminalPanel>

      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>
    </section>
  );
}

const RANK: Record<Phase, number> = {
  idle: 0,
  observing: 1,
  evaluating: 2,
  approved: 3,
  rejected: 3,
  executing: 4,
  completed: 5,
  partial: 5,
};

function PhaseRail({ phase, progress }: { phase: Phase; progress: number }) {
  const rejected = phase === "rejected";
  const partial = phase === "partial";
  const bar = rejected ? "bg-danger" : partial ? "bg-warning" : "bg-signal";
  const rail: Phase[] = ["observing", "evaluating", rejected ? "rejected" : "approved", "executing", partial ? "partial" : "completed"];
  const current = RANK[phase];
  const rank = (p: Phase) => RANK[p];

  return (
    <div className="relative border-b border-border px-4 py-3">
      {/* run progress: how far through the scenario's events the runtime is */}
      <span
        aria-hidden="true"
        className={`absolute bottom-[-1px] left-0 h-px transition-[width] duration-500 ease-out motion-reduce:transition-none ${bar}`}
        style={{ width: `${progress * 100}%` }}
      />
      <p className="sr-only">Runtime state: {PHASE_LABEL[phase]}</p>
      <ol aria-hidden="true" className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs">
        <li className={phase === "idle" ? "text-text" : "text-muted"}>{PHASE_LABEL.idle}</li>
        {rail.map((p) => {
          const r = rank(p);
          const isCurrent = p === phase;
          const reached = r <= current && phase !== "idle";
          const skipped = rejected && r > 3;
          const tone = isCurrent
            ? p === "rejected"
              ? "text-danger"
              : p === "partial"
                ? "text-warning"
                : p === "completed"
                  ? "text-success"
                  : "text-signal"
            : reached
              ? "text-text"
              : "text-muted";
          return (
            <li key={p} className={`flex items-center gap-2 ${tone} ${skipped ? "line-through" : ""}`}>
              <span className="text-muted">/</span>
              {isCurrent ? `[${PHASE_LABEL[p]}]` : PHASE_LABEL[p]}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function Result({ scenario }: { scenario: Scenario }) {
  const o = scenario.outcome;

  if (o.kind === "completed") {
    const t = o.trade;
    return (
      <>
        <StatusIndicator status="pass" label="Both legs settled (simulated)" />
        <dl className="mt-2">
          <Metric label="Spot Edge" value={signedUsd(t.spotEdge)} />
          <Metric label="Price Impact" value={signedUsd(-t.priceImpact)} tone="muted" />
          <Metric label="LP Fees (0.30% × 2)" value={signedUsd(-t.lpFees)} tone="muted" />
          <Metric label="Gross Result" value={signedUsd(t.gross)} />
          <Metric label="Execution Costs" value={signedUsd(-t.fixedCosts)} tone="muted" />
          <Metric label="Net Result" value={signedUsd(t.net)} tone="success" emphasis />
          <Metric label="Spread" value={`${pct(t.spreadBefore)} → ${pctFloor(t.spreadAfter)}`} />
        </dl>
      </>
    );
  }

  if (o.kind === "rejected") {
    return (
      <>
        <StatusIndicator status="rejected" label={`Rejected · ${o.reasonCode}`} />
        <p className="mt-3 text-sm text-text">{o.reason}</p>
        <p className="mt-2 text-sm text-muted">
          The estimate looked like {signedUsd(o.estimate.net)}. Nothing was submitted, and the next cycle re-evaluates with fresh data.
        </p>
      </>
    );
  }

  return (
    <>
      <StatusIndicator status="warning" label={`Partial · ${o.reasonCode}`} />
      <dl className="mt-2">
        <Metric label="Open Exposure" value={`${o.exposureTokens} tokens`} hint={`on ${BUY_VENUE}`} tone="warning" />
        <Metric label="Cost of Confirmed Leg" value={usd(o.exposureCost)} />
        <Metric label="Unwind Now (Estimate)" value={signedUsd(o.unwindEstimate)} tone="danger" hint="not executed" />
        <Metric label="New Execution" value="paused" tone="warning" />
      </dl>
      <p className="mt-3 text-sm text-muted">
        No settled P&amp;L: one leg is still open. Recovery options are retrying the sell leg when the venue resumes, unwinding, or holding as inventory. A person decides.
      </p>
    </>
  );
}
