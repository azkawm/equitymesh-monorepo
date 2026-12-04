import type { Hex } from "viem";

/**
 * In-memory snapshot types (bigint amounts). The cycle logger (phase 8) serialises these into
 * the string-based record format of docs/BOT_SPEC.md section 2.2.
 */

export interface OracleReading {
  stockPriceE8: bigint;
  ethPriceE8: bigint;
  updatedAt: bigint; // unix seconds
  ageSec: number; // onchain: block timestamp - updatedAt; api: wall clock - API calculation time
  /** Where stockPriceE8 / updatedAt come from. ethPriceE8 is always the chain's ETH oracle. */
  source: "onchain" | "api";
  /** API only: the upstream data provider the API names (e.g. "twelve_data", "simulation"), else null. */
  provider?: string | null;
}

export interface VenueSnapshot {
  chainId: number;
  name: string;
  blockNumber: bigint;
  blockTimestamp: bigint;
  poolId: Hex;
  stockIsCurrency0: boolean;
  sqrtPriceX96: bigint;
  tick: number;
  lpFee: number; // v4 fee units (3000 = 0.30%)
  midPriceE8: bigint;
  liquidity: bigint;
  oracle: OracleReading; // this chain's own MockOracle
  deviationBps: number; // pool mid vs this chain's oracle
  hook: { paused: boolean; maxQuotePerSwap: bigint; maxStockPerSwap: bigint }; // 0 = unlimited
  stock: {
    uiMultiplier: bigint; // ERC-8056, 1e18 = 1.0, currently effective
    pendingUiMultiplier: bigint | null; // set only while a change is scheduled in the future
    pendingEffectiveAt: bigint | null;
  };
  gas: { gasPriceWei: bigint; l1FeeWeiPerSwap: bigint | null; /** per-swap gas units assumed for this chain (config) */ swapGasUnits: bigint };
  bot: { quote: bigint; stock: bigint; eth: bigint };
}

export interface VenueReadError {
  chainId: number;
  name: string;
  message: string;
}

/** One stock across every venue it is deployed on. */
export interface MarketSnapshot {
  /** Price API key of the stock, e.g. "NVDA". */
  ticker: string;
  /** Stock token symbol, e.g. "mNVDA". */
  stockSymbol: string;
  takenAt: Date;
  /** Reference oracle (REFERENCE_CHAIN_ID venue, else first readable venue) for the header / logs. */
  oracle: OracleReading | null;
  /** Venues that were read successfully, in config order. */
  venues: VenueSnapshot[];
  /** Readable AND not paused. */
  activeChainIds: number[];
  cheapestChainId: number | null;
  richestChainId: number | null;
  /** (richest - cheapest) / cheapest among active venues; null with fewer than 2 active venues. */
  gapBps: number | null;
  errors: VenueReadError[];
  /** Set when PRICE_SOURCE=api and the API could not be read; this stock then trades nothing. */
  priceError: string | null;
  readMs: number;
}
