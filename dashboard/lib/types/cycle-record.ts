// Mirror of the bot's cycle log line, schemaVersion 3.
// Source of truth: bot/src/log/cycleRecord.ts (toCycleRecord). docs/BOT_SPEC.md §2 still
// describes v2 (mIDR); v3 adds `ticker`, `session`, `markets`, `market.ticker`,
// `assets.stocks` and per-stock inventory. Keep this file in step with the bot.
//
// Amount fields are raw integer strings: quote (mUSDT) has 6 decimals, stock 18, ETH 18.
// *E8 prices are quote per stock with 8 decimals. *Bps are integer basis points.

export type Outcome =
  | "NO_ACTION"
  | "WAIT"
  | "REJECTED"
  | "STALE"
  | "SIMULATED"
  | "SKIPPED"
  | "EXECUTED"
  | "PARTIAL"
  | "FAILED"
  | "HALTED";

export type EvaluationStatus = "NO_ACTION" | "WAIT" | "REJECTED" | "FAILED" | "APPROVED";

export type OracleReading = {
  stockPriceE8: string;
  ethPriceE8: string;
  updatedAt: string | null;
  ageSec: number;
  source: "api" | "onchain";
  /** which price API answered, e.g. "twelve_data" or "simulation" */
  provider?: string | null;
};

export type Venue = {
  chainId: number;
  name: string;
  blockNumber: number;
  poolId: string;
  midPriceE8: string;
  deviationBps: number;
  liquidity: string;
  hook: { paused: boolean; maxQuotePerSwap: string; maxStockPerSwap: string };
  stock: { uiMultiplier: string; pendingUiMultiplier: string | null; pendingEffectiveAt: string | null };
  gas: { gasPriceWei: string; l1FeeWeiPerSwap: string | null; swapGasUnits: string };
  oracle: OracleReading;
};

export type Costs = {
  quoteIn: string;
  stockOut: string;
  quoteOut: string;
  midEdge: string;
  lpFeeBuy: string;
  lpFeeSell: string;
  priceImpact: string;
  gross: string;
  gasUnitsBuy: string;
  gasUnitsSell: string;
  gasBuy: string;
  gasSell: string;
  rebalanceReserve: string;
  net: string;
};

export type RiskCheck = { code: string; name: string; pass: boolean; value: string | null; limit: string | null; detail: string };

export type Leg = {
  side: "BUY" | "SELL";
  chainId: number;
  attempt: number;
  status: "CONFIRMED" | "REVERTED" | "NOT_SENT" | "TIMEOUT";
  txHash: string | null;
  amountIn: string;
  minAmountOut: string;
  amountOut: string | null;
  deadline: string;
  gasUsed: string | null;
  effectiveGasPriceWei: string | null;
  l1FeeWei: string | null;
  blockNumber: number | null;
  revertReason: string | null;
  quotedAmountOut: string;
  simulatedAmountOut: string | null;
  hookEvents: number;
};

export type InventoryRow = { chainId: number; quote: string; eth: string; stocks: Record<string, string> };

export type CycleRecord = {
  schemaVersion: 3;
  cycleId: string;
  assets: { quoteSymbol: string; quoteDecimals: number; stocks: { ticker: string; symbol: string; decimals: number }[] };
  startedAt: string;
  finishedAt: string;
  mode: "DRY_RUN" | "LIVE";
  strategy: { id: string; role: "PRIMARY" };
  outcome: Outcome;
  reasonCode: string;
  ticker: string | null;
  session: {
    state: "OPEN" | "CLOSED";
    reason: "REGULAR_HOURS" | "WEEKEND" | "HOLIDAY" | "BEFORE_OPEN" | "AFTER_CLOSE" | "OUTSIDE_CALENDAR";
    nyDate: string;
    nyTime: string;
  } | null;
  timings: { monitorMs: number; strategyMs: number; riskMs: number | null; executionMs: number | null };
  markets: {
    ticker: string;
    stockSymbol: string;
    gapBps: number | null;
    status: EvaluationStatus | null;
    reasonCode: string | null;
    priceError: string | null;
  }[];
  market: { ticker: string; oracle: OracleReading | null; venues: Venue[]; gapBps: number | null } | null;
  proposal: {
    action: "ARBITRAGE" | "NO_ACTION" | "WAIT";
    buyChainId: number | null;
    sellChainId: number | null;
    quoteIn: string | null;
    expectedStockOut: string | null;
    expectedQuoteOut: string | null;
    expectedGross: string | null;
    waitUntil: string | null;
    rationale: string | null;
    confidence: number | null;
    contextUsed: string[];
  } | null;
  risk: { approved: boolean; reasonCode: string; checks: RiskCheck[] } | null;
  costs: { estimated: Costs | null; actual: Costs | null };
  execution: { legs: Leg[]; gapAfterBps: number | null } | null;
  inventory: { before: InventoryRow[]; after: InventoryRow[] | null };
  shadow: null;
  breaker: { open: boolean; reason: string | null };
  errors: { stage: "MONITOR" | "STRATEGY" | "RISK" | "EXECUTION" | "LOG"; message: string }[];
};
