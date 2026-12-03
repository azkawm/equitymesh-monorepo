import type { Policy } from "../config/policy";
import type { MarketSnapshot } from "../monitor/types";

/** Strategy interface from docs/BOT_SPEC.md section 4 (bigint in memory). */

export type ProposalAction = "ARBITRAGE" | "NO_ACTION" | "WAIT";

export interface Proposal {
  strategyId: string;
  action: ProposalAction;
  /** Why: NO_GROSS_EDGE, INSUFFICIENT_ACTIVE_VENUES, AI_WAIT, ... ("PROPOSED" for ARBITRAGE). */
  reasonCode: string;
  buyChainId: number | null;
  sellChainId: number | null;
  /** Strategy's size. The risk engine re-quotes it independently and never trusts the expectations below. */
  quoteIn: bigint | null;
  expectedStockOut: bigint | null;
  expectedQuoteOut: bigint | null;
  expectedGross: bigint | null;
  waitUntil: Date | null; // AI only
  rationale: string | null;
  confidence: number | null; // AI only, informational
  contextUsed: string[];
  /** Free-form numbers for debugging (not part of the cycle-log contract). */
  diagnostics: Record<string, string>;
}

/** Live quote: exact input on `chainId`; quoteToStock = buy the stock with the quote token. */
export type QuoteFn = (chainId: number, quoteToStock: boolean, amountIn: bigint) => Promise<bigint>;

export interface StrategyContext {
  pendingCorporateActions: {
    chainId: number;
    currentUiMultiplier: bigint;
    pendingUiMultiplier: bigint;
    effectiveAt: bigint;
  }[];
  oracleAgeSec: number;
  marketSession: "OPEN" | "CLOSED" | "UNKNOWN";
  /** Last N cycle summaries (filled once the cycle log exists, phase 8). */
  recentCycles: { startedAt: string; outcome: string; reasonCode: string; gapBps: number | null }[];
}

export interface StrategyInput {
  market: MarketSnapshot;
  policy: Readonly<Policy>;
  context: StrategyContext;
  quote: QuoteFn;
}

export interface Strategy {
  id: string;
  propose(input: StrategyInput): Promise<Proposal>;
}

export function buildContext(
  market: MarketSnapshot,
  marketSession: StrategyContext["marketSession"],
  recentCycles: StrategyContext["recentCycles"] = [],
): StrategyContext {
  return {
    pendingCorporateActions: market.venues
      .filter((v) => v.stock.pendingEffectiveAt !== null)
      .map((v) => ({
        chainId: v.chainId,
        currentUiMultiplier: v.stock.uiMultiplier,
        pendingUiMultiplier: v.stock.pendingUiMultiplier!,
        effectiveAt: v.stock.pendingEffectiveAt!,
      })),
    oracleAgeSec: Math.max(0, ...market.venues.map((v) => v.oracle.ageSec)),
    marketSession,
    recentCycles,
  };
}

export function noAction(strategyId: string, reasonCode: string, rationale: string, extra: Partial<Proposal> = {}): Proposal {
  return {
    strategyId,
    action: "NO_ACTION",
    reasonCode,
    buyChainId: null,
    sellChainId: null,
    quoteIn: null,
    expectedStockOut: null,
    expectedQuoteOut: null,
    expectedGross: null,
    waitUntil: null,
    rationale,
    confidence: null,
    contextUsed: [],
    diagnostics: {},
    ...extra,
  };
}
