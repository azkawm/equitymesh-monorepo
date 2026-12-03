/**
 * Token decimals and display labels for the stock / quote pools (e.g. mNVDA / mUSDT).
 * Mirrors contracts/script/utils/PriceMath.sol: the quote token follows USDT (6 decimals),
 * stock tokens have 18, oracle prices have 8. Deployment files are checked against these
 * at load time, so a token with different decimals fails fast instead of mis-pricing.
 *
 * "quote" in names = the quote token (mUSDT); amounts are raw token units.
 */

export const QUOTE_DECIMALS = 6;
export const STOCK_DECIMALS = 18;
export const PRICE_DECIMALS = 8;

/** 1 whole quote token (1 USD) in raw units. */
export const QUOTE_UNIT = 10n ** BigInt(QUOTE_DECIMALS);
/** 1 whole stock token in raw units. */
export const STOCK_UNIT = 10n ** BigInt(STOCK_DECIMALS);

export interface StockAsset {
  /** Price API key, e.g. "NVDA". */
  ticker: string;
  /** Token symbol, e.g. "mNVDA". */
  symbol: string;
  decimals: number;
}

/** The quote token (shared by every pool) and the stocks the bot trades, identical on every venue. */
export interface Assets {
  quoteSymbol: string;
  quoteDecimals: number;
  stocks: StockAsset[];
}

interface DeploymentAssets {
  chainName: string;
  quoteSymbol: string;
  quoteDecimals: number;
  stocks: Record<string, { stockSymbol: string; stockDecimals: number }>;
}

/**
 * Validates that every venue uses the same quote token, that a stock has the same symbol wherever it
 * is deployed, and that all decimals are the ones this build expects. `tickers` = the stocks traded.
 */
export function assetsOf(deployments: DeploymentAssets[], tickers: string[]): Assets {
  const first = deployments[0];
  if (!first) throw new Error("no deployments configured");
  const stocks = new Map<string, StockAsset & { chainName: string }>();
  for (const d of deployments) {
    if (d.quoteDecimals !== QUOTE_DECIMALS) {
      throw new Error(`${d.chainName}: quote token has ${d.quoteDecimals} decimals, this bot expects ${QUOTE_DECIMALS}`);
    }
    if (d.quoteSymbol !== first.quoteSymbol) {
      throw new Error(`quote token symbols differ between venues: ${first.chainName} ${first.quoteSymbol}, ${d.chainName} ${d.quoteSymbol}`);
    }
    for (const [ticker, s] of Object.entries(d.stocks)) {
      if (s.stockDecimals !== STOCK_DECIMALS) {
        throw new Error(`${d.chainName}: ${ticker} has ${s.stockDecimals} decimals, this bot expects ${STOCK_DECIMALS}`);
      }
      const seen = stocks.get(ticker);
      if (seen && seen.symbol !== s.stockSymbol) {
        throw new Error(`${ticker} symbols differ between venues: ${seen.chainName} ${seen.symbol}, ${d.chainName} ${s.stockSymbol}`);
      }
      if (!seen) stocks.set(ticker, { ticker, symbol: s.stockSymbol, decimals: s.stockDecimals, chainName: d.chainName });
    }
  }
  return {
    quoteSymbol: first.quoteSymbol,
    quoteDecimals: first.quoteDecimals,
    stocks: tickers.map((t) => {
      const s = stocks.get(t);
      if (!s) throw new Error(`stock ${t} is not deployed on any venue`);
      return { ticker: s.ticker, symbol: s.symbol, decimals: s.decimals };
    }),
  };
}
