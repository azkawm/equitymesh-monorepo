// Real, static deployment data: chains, tickers, pool IDs and contract addresses
// come straight from contracts/deployments/<chainId>.json (schemaVersion 3).
import base from "../../contracts/deployments/84532.json";
import sepolia from "../../contracts/deployments/11155111.json";
import unichain from "../../contracts/deployments/1301.json";

export type StockDeployment = {
  ticker: string;
  stockSymbol: string;
  stockDecimals: number;
  stockToken: string;
  stockOracle: string;
  poolId: string;
};

export type Deployment = {
  chainId: number;
  chainName: string;
  quoteSymbol: string;
  quoteDecimals: number;
  quoteToken: string;
  hook: string;
  router: string;
  poolManager: string;
  lpFee: number;
  bot: string;
  stocks: StockDeployment[];
  explorer: string;
};

const EXPLORERS: Record<number, string> = {
  84532: "https://sepolia.basescan.org",
  1301: "https://sepolia.uniscan.xyz",
  11155111: "https://sepolia.etherscan.io",
};

type RawDeployment = typeof base;

function normalize(d: RawDeployment): Deployment {
  return {
    chainId: d.chainId,
    chainName: d.chainName,
    quoteSymbol: d.quoteSymbol,
    quoteDecimals: d.quoteDecimals,
    quoteToken: d.quoteToken,
    hook: d.hook,
    router: d.router,
    poolManager: d.poolManager,
    lpFee: d.lpFee,
    bot: d.bot,
    stocks: Object.entries(d.stocks)
      .map(([ticker, s]) => ({
        ticker,
        stockSymbol: s.stockSymbol,
        stockDecimals: s.stockDecimals,
        stockToken: s.stockToken,
        stockOracle: s.stockOracle,
        poolId: s.poolId,
      }))
      .sort((a, b) => a.ticker.localeCompare(b.ticker)),
    explorer: EXPLORERS[d.chainId],
  };
}

export const deployments: Deployment[] = [base, unichain, sepolia].map((d) => normalize(d as RawDeployment));

export const chainName = (chainId: number) => deployments.find((d) => d.chainId === chainId)?.chainName ?? `Chain ${chainId}`;

/** Every ticker deployed on every chain, sorted. */
export const tickers = [...new Set(deployments.flatMap((d) => d.stocks.map((s) => s.ticker)))].sort();

export const addressUrl = (chainId: number, address: string) => {
  const d = deployments.find((x) => x.chainId === chainId);
  return d ? `${d.explorer}/address/${address}` : null;
};
