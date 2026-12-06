// API response shapes (docs/API.md): rows are type-only imports from @equitymesh/db, plus the
// fields the route handlers add.
import type { AppliedControl, ControlLogItem, ControlSettings, CycleSummary, IndexerCursor, LegRow, MarketLatest, Metrics, OraclePriceItem, Page, ReferencePricePoint, SwapItem, Trade } from "@equitymesh/db";
import type { ChainCandles, GapSample, Interval } from "../server/series";

export type { CycleSummary, MarketLatest, Metrics, ReferencePricePoint };
export type MarketView = MarketLatest["view"];
export type Venue = MarketView["venues"][number];

/** /api/control: the settings an operator or a chat AI may change, what the bot applied, and the change log */
export type ControlView = {
  writable: boolean;
  limits: { maxMinNetProfit: number; maxMinGapBps?: number; minActiveChains: number; defaultPauseTtlSec: number; maxTtlSec: number };
  settings: ControlSettings;
  applied: (AppliedControl & { chains: { chainId: number; name: string }[] }) | null;
  log: ControlLogItem[];
};

/** /api/health */
export type Health = {
  ok: boolean;
  bot: { alive: boolean; lastCycleAt: string | null; lastCycleAgeSec: number | null; staleAfterSec: number; breakerOpen: boolean };
};

/** /api/status */
export type Status = {
  mode: string | null;
  strategy: string | null;
  session: CycleSummary["session"];
  breakerOpen: boolean;
  lastCycle: CycleSummary | null;
  cycleCount: number;
  firstCycleAt: string | null;
  stocks: { ticker: string; stockSymbol: string; chainIds: number[] }[];
  chains: { chainId: number; name: string }[];
  priceSource: { source: string; provider: string | null } | null;
};

/** /api/metrics */
export type MetricsResponse = Metrics & { window: Window };
export type Window = "1h" | "24h" | "7d" | "30d" | "all";

/** /api/cycles */
export type CyclePage = Page<CycleSummary>;

/** /api/trades: legs carry the chain name and an explorer link */
export type TradeLeg = LegRow & { chainName: string; explorerUrl: string | null };
export type TradeItem = Omit<Trade, "legs"> & { legs: TradeLeg[] };
export type TradePage = { items: TradeItem[]; nextBefore: string | null };

/** /api/swaps */
export type SwapRow = SwapItem & { chainName: string; explorerUrl: string | null };
export type SwapPage = { items: SwapRow[]; nextBefore: string | null };

/** /api/inventory (null before the bot's first cycle) */
export type Inventory = {
  cycleId: string;
  at: string;
  phase: "before" | "after";
  total: string;
  chains: {
    chainId: number;
    quote: string;
    ethWei: string;
    ethValue: string | null;
    stocks: { ticker: string; balance: string; priceE8: string | null; value: string | null }[];
    total: string;
  }[];
} | null;

/** /api/prices/oracle/latest: newest update per oracle (chain × ticker) */
export type OracleLatest = {
  kind: string;
  staleAfterSec: number;
  items: (OraclePriceItem & { chainName: string; ageSec: number; stale: boolean })[];
};

/** /api/indexer */
export type IndexerStatus = {
  ok: boolean;
  staleAfterSec: number;
  chains: {
    chainId: number;
    name: string;
    indexedBlock: number;
    safeHeadBlock: number;
    lagBlocks: number;
    updatedAt: string;
    alive: boolean;
    streams: IndexerCursor[];
  }[];
};

/** /api/prices/gap */
export type GapResponse = { ticker: string; interval: Interval; from: string; to: string; items: GapSample[] };

/** /api/prices/pools */
export type PoolsResponse = { ticker: string; interval: Interval; from: string; to: string; chains: (ChainCandles & { name: string })[] };

/** /api/prices/reference */
export type ReferenceResponse = { ticker: string; items: ReferencePricePoint[] };

export type { GapSample };
