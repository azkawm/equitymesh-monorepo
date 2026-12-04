/**
 * Shapes the database accepts. They mirror the bot's cycles.jsonl record (docs/BOT_SPEC.md
 * section 2, schemaVersion 3) as plain JSON: amounts and prices are integer strings, times are
 * ISO-8601. Only the fields the tables use are listed; the full record is stored as JSON too.
 */

export interface CostsJson {
  quoteIn: string;
  gross: string;
  net: string;
  [k: string]: unknown;
}

export interface LegJson {
  side: string;
  chainId: number;
  attempt: number;
  status: string;
  txHash: string | null;
  amountIn: string;
  minAmountOut: string;
  amountOut: string | null;
  quotedAmountOut: string;
  gasUsed: string | null;
  effectiveGasPriceWei: string | null;
  l1FeeWei: string | null;
  blockNumber: number | null;
  revertReason: string | null;
  [k: string]: unknown;
}

export interface InventoryRowJson {
  chainId: number;
  quote: string;
  eth: string;
  stocks: Record<string, string>;
}

export interface OracleJson {
  stockPriceE8: string;
  ethPriceE8: string;
  updatedAt: string | null;
  ageSec: number;
  source: string;
  provider?: string | null;
}

export interface CycleRecordJson {
  schemaVersion: number;
  cycleId: string;
  startedAt: string;
  finishedAt: string;
  mode: string;
  strategy: { id: string; role?: string };
  outcome: string;
  reasonCode: string | null;
  ticker: string | null;
  session: { state: string; reason: string; nyDate?: string; nyTime?: string } | null;
  timings: { monitorMs: number; strategyMs: number; riskMs: number | null; executionMs: number | null };
  markets: { ticker: string; stockSymbol: string; gapBps: number | null; status: string | null; reasonCode: string | null; priceError: string | null }[];
  market: { ticker: string; oracle: OracleJson | null; gapBps: number | null; [k: string]: unknown } | null;
  proposal: { action: string; buyChainId: number | null; sellChainId: number | null; quoteIn: string | null; expectedGross: string | null; [k: string]: unknown } | null;
  risk: { approved: boolean; reasonCode: string; [k: string]: unknown } | null;
  costs: { estimated: CostsJson | null; actual: CostsJson | null };
  execution: { legs: LegJson[]; gapAfterBps: number | null } | null;
  inventory: { before: InventoryRowJson[]; after: InventoryRowJson[] | null };
  breaker: { open: boolean; reason: string | null };
  errors: unknown[];
  [k: string]: unknown;
}

/** Live view of one stock across venues, as the bot saw it this cycle (not part of cycles.jsonl). */
export interface MarketViewJson {
  ticker: string;
  stockSymbol: string;
  takenAt: string;
  gapBps: number | null;
  cheapestChainId: number | null;
  richestChainId: number | null;
  priceError: string | null;
  reference: OracleJson | null;
  venues: {
    chainId: number;
    name: string;
    blockNumber: number;
    poolId: string;
    midPriceE8: string;
    deviationBps: number | null;
    paused: boolean;
    lpFee: number;
    liquidity: string;
    maxQuotePerSwap: string;
    maxStockPerSwap: string;
    gasPriceWei: string;
    bot: { quote: string; stock: string; eth: string };
  }[];
  errors: { chainId: number; name: string; message: string }[];
}
