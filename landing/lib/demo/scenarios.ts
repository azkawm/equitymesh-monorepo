import { pct, pctFloor, quoteOutForExactIn, signedUsd, simulateArbitrage, usd, type TradeInputs, type TradeResult } from "./amm";
import type { Phase } from "./state-machine";

// Illustrative inputs from the landing brief. Chain names follow the repo's real
// first trade route (buy Unichain Sepolia, sell Base Sepolia); the numbers do not.
// The asset is mAAPL, one of the deployed mock US stocks; its pools quote in mUSDT,
// so USD prices match the real venues even though these values are illustrative.
export const DEMO_INPUTS: TradeInputs = {
  buyPool: { stock: 1000, quote: 245_000 },
  sellPool: { stock: 1000, quote: 255_000 },
  feeRate: 0.003,
  quantity: 10,
  fixedCosts: 5,
  reference: 250,
};

export const BUY_VENUE = "Unichain Sepolia";
export const SELL_VENUE = "Base Sepolia";
export const ASSET = "mAAPL";

// Demo policy. Shapes mirror bot/src/risk/riskEngine.ts; values are sized for the demo pools.
export const DEMO_POLICY = {
  maxReferenceAgeSec: 600,
  minNetProfit: 10,
  maxSlippageBps: 50,
  maxNotional: 5_000,
  maxRetryLoss: 50,
  inventory: { buyVenueQuote: 10_000, sellVenueStock: 50 },
};

export type CheckStatus = "pass" | "pending" | "rejected";

export type PolicyCheck = {
  id: "eligibility" | "freshness" | "inventory" | "profit" | "slippage" | "exposure";
  name: string;
  code: string; // the bot's reject code, or how the check is enforced when it has none
  status: CheckStatus;
  detail: string;
};

export type LogTone = "info" | "pass" | "warn" | "fail";

export type TraceStep = {
  phase: Phase; // phase the runtime is in once this line prints
  tone: LogTone;
  text: string;
  detail?: string;
  /** Policy rows resolve at this step (the inspector shows them as pending before). */
  revealsPolicy?: boolean;
  /** Announced to screen readers through the polite live region. */
  announce?: string;
};

export type ScenarioId = "profitable" | "stale" | "partial";

export type Outcome =
  | { kind: "completed"; trade: TradeResult }
  | { kind: "rejected"; reasonCode: string; reason: string; estimate: TradeResult }
  | {
      kind: "partial";
      reasonCode: string;
      trade: TradeResult;
      exposureTokens: number;
      exposureCost: number;
      unwindEstimate: number; // realized loss if the confirmed leg were reversed now
    };

export type Scenario = {
  id: ScenarioId;
  label: string;
  summary: string;
  referenceAgeSec: number;
  steps: TraceStep[];
  policy: PolicyCheck[];
  outcome: Outcome;
};

function policyChecks(trade: TradeResult, referenceAgeSec: number): PolicyCheck[] {
  const p = DEMO_POLICY;
  const fresh = referenceAgeSec <= p.maxReferenceAgeSec;
  const inventoryOk = p.inventory.buyVenueQuote >= trade.buyCost && p.inventory.sellVenueStock >= DEMO_INPUTS.quantity;
  return [
    {
      id: "eligibility",
      name: "Asset Eligibility",
      code: "planned: registry check, not in the bot yet",
      status: "pass",
      detail: `${ASSET} registered on both venues`,
    },
    {
      id: "freshness",
      name: "Reference Freshness",
      code: "ORACLE_STALE",
      status: fresh ? "pass" : "rejected",
      detail: `age ${referenceAgeSec}s (limit ${p.maxReferenceAgeSec}s)`,
    },
    {
      id: "inventory",
      name: "Inventory",
      code: "INSUFFICIENT_INVENTORY",
      status: inventoryOk ? "pass" : "rejected",
      detail: `${usd(p.inventory.buyVenueQuote, 0)} on ${BUY_VENUE} · ${p.inventory.sellVenueStock} ${ASSET} on ${SELL_VENUE}`,
    },
    {
      id: "profit",
      name: "Minimum Net Profit",
      code: "NET_PROFIT_BELOW_MINIMUM",
      status: trade.net >= p.minNetProfit ? "pass" : "rejected",
      detail: `est. ${signedUsd(trade.net)} (min ${usd(p.minNetProfit)})`,
    },
    {
      id: "slippage",
      name: "Maximum Slippage",
      code: "enforced on-chain: router minAmountOut",
      status: "pass",
      detail: `min-out set ${p.maxSlippageBps} bps under the fresh quote`,
    },
    {
      id: "exposure",
      name: "Exposure Limit",
      code: "SIZE_ABOVE_MAX",
      status: trade.buyCost <= p.maxNotional ? "pass" : "rejected",
      detail: `${usd(trade.buyCost)} notional (limit ${usd(p.maxNotional, 0)})`,
    },
  ];
}

function discoverySteps(trade: TradeResult, referenceAgeSec: number): TraceStep[] {
  return [
    {
      phase: "observing",
      tone: "info",
      text: `Asset discovered: ${ASSET} on ${BUY_VENUE} and ${SELL_VENUE}`,
      announce: "Runtime observing markets.",
    },
    {
      phase: "observing",
      tone: "info",
      text: `Quotes received: ${BUY_VENUE} ${usd(trade.buySpotBefore)}, ${SELL_VENUE} ${usd(trade.sellSpotBefore)}`,
      detail: `reference ${usd(DEMO_INPUTS.reference)} (age ${referenceAgeSec}s) · spread ${pct(trade.spreadBefore)}`,
    },
    {
      phase: "evaluating",
      tone: "info",
      text: "Inventory checked: no bridge needed, both legs funded",
      detail: `${usd(DEMO_POLICY.inventory.buyVenueQuote, 0)} on ${BUY_VENUE} · ${DEMO_POLICY.inventory.sellVenueStock} ${ASSET} on ${SELL_VENUE}`,
      announce: "Runtime evaluating the opportunity.",
    },
    {
      phase: "evaluating",
      tone: "info",
      text: `Simulation completed: ${DEMO_INPUTS.quantity} ${ASSET} per leg`,
      detail: `gross ${signedUsd(trade.gross)} · net ${signedUsd(trade.net)} after ${usd(trade.fixedCosts)} costs`,
    },
  ];
}

export function buildScenarios(): Record<ScenarioId, Scenario> {
  const trade = simulateArbitrage(DEMO_INPUTS);
  const fresh = 42;
  const stale = 900;

  const profitable: Scenario = {
    id: "profitable",
    label: "Profitable",
    summary: "A real price gap, fresh data, every check passes, both legs settle.",
    referenceAgeSec: fresh,
    policy: policyChecks(trade, fresh),
    outcome: { kind: "completed", trade },
    steps: [
      ...discoverySteps(trade, fresh),
      {
        phase: "approved",
        tone: "pass",
        text: "Policy passed: 6 of 6 checks",
        revealsPolicy: true,
        announce: "Policy passed. Trade approved.",
      },
      {
        phase: "executing",
        tone: "info",
        text: `Buy submitted on ${BUY_VENUE}, sell submitted on ${SELL_VENUE} (simulated)`,
        detail: "both legs sent at once, each with its own min-out and deadline",
        announce: "Executing both legs.",
      },
      {
        phase: "executing",
        tone: "pass",
        text: "Both legs confirmed (simulated)",
        detail: `paid ${usd(trade.buyCost)} · received ${usd(trade.sellRevenue)}`,
      },
      {
        phase: "completed",
        tone: "pass",
        text: "Report generated: APPROVED, both legs settled",
        detail: `net ${signedUsd(trade.net)} · spread ${pct(trade.spreadBefore)} → ${pctFloor(trade.spreadAfter)}`,
        announce: `Completed. Simulated net result ${signedUsd(trade.net)}.`,
      },
    ],
  };

  const staleEstimate = trade;
  const staleScenario: Scenario = {
    id: "stale",
    label: "Stale Reference",
    summary: "The gap looks profitable, but the reference price is too old to trust.",
    referenceAgeSec: stale,
    policy: policyChecks(staleEstimate, stale),
    outcome: {
      kind: "rejected",
      reasonCode: "ORACLE_STALE",
      reason: `Reference price is ${stale}s old; the limit is ${DEMO_POLICY.maxReferenceAgeSec}s.`,
      estimate: staleEstimate,
    },
    steps: [
      ...discoverySteps(staleEstimate, stale),
      {
        phase: "rejected",
        tone: "fail",
        text: "Policy rejected: ORACLE_STALE",
        detail: `reference age ${stale}s exceeds ${DEMO_POLICY.maxReferenceAgeSec}s · nothing submitted`,
        revealsPolicy: true,
        announce: "Rejected. Reference price is stale. Nothing was submitted.",
      },
    ],
  };

  // Partial: the sell venue is paused between approval and inclusion. The bot's
  // failed-leg policy (docs/BOT_SPEC.md §3.3) allows one retry only if the venue
  // is live, so the retry is skipped and the circuit breaker opens.
  const unwindRevenue = quoteOutForExactIn(trade.buyPoolAfter, DEMO_INPUTS.quantity, DEMO_INPUTS.feeRate);
  const unwindEstimate = unwindRevenue - trade.buyCost - DEMO_INPUTS.fixedCosts;

  const partial: Scenario = {
    id: "partial",
    label: "Partial Execution",
    summary: "One leg confirms, the other fails. The runtime stops and reports the exposure.",
    referenceAgeSec: fresh,
    policy: policyChecks(trade, fresh),
    outcome: {
      kind: "partial",
      reasonCode: "LEG_FAILED",
      trade,
      exposureTokens: DEMO_INPUTS.quantity,
      exposureCost: trade.buyCost,
      unwindEstimate,
    },
    steps: [
      ...discoverySteps(trade, fresh),
      {
        phase: "approved",
        tone: "pass",
        text: "Policy passed: 6 of 6 checks",
        revealsPolicy: true,
        announce: "Policy passed. Trade approved.",
      },
      {
        phase: "executing",
        tone: "info",
        text: `Buy submitted on ${BUY_VENUE}, sell submitted on ${SELL_VENUE} (simulated)`,
        detail: "both legs sent at once, each with its own min-out and deadline",
        announce: "Executing both legs.",
      },
      {
        phase: "executing",
        tone: "pass",
        text: `Buy leg confirmed on ${BUY_VENUE} (simulated)`,
        detail: `paid ${usd(trade.buyCost)} for ${DEMO_INPUTS.quantity} ${ASSET}`,
      },
      {
        phase: "executing",
        tone: "fail",
        text: `Sell leg failed on ${SELL_VENUE}: venue paused by hook (simulated)`,
        detail: "retry skipped: the failed-leg policy only retries on a live venue",
      },
      {
        phase: "partial",
        tone: "warn",
        text: "PARTIAL: LEG_FAILED · circuit breaker open, new execution paused",
        detail: `exposure ${DEMO_INPUTS.quantity} ${ASSET} on ${BUY_VENUE} · recovery needs a human decision`,
        announce: "Partial execution. One leg failed. New execution is paused.",
      },
    ],
  };

  return { profitable, stale: staleScenario, partial };
}

export const SCENARIO_ORDER: ScenarioId[] = ["profitable", "stale", "partial"];

/** Delay before each trace line prints. Eight lines at this pace run about 6 seconds. */
export const STEP_MS = 720;
