import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { getAddress, type Address } from "viem";
import { z } from "zod";
import { FEED_CHAINS, ORACLES_FILE } from "./config";

/** feed/oracles.json: the PriceOracle per chain (committed; addresses are public). */
const oracleSchema = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/).transform((a) => getAddress(a)),
  /** block before the deploy transaction: where the indexer starts reading PriceUpdated */
  fromBlock: z.number().int().nonnegative(),
  admin: z.string(),
  updater: z.string(),
  manager: z.string(),
  maxPriceAge: z.number().int(),
  deployTx: z.string(),
});
export type OracleRecord = z.infer<typeof oracleSchema>;
const oraclesSchema = z.record(z.string().regex(/^\d+$/), oracleSchema);

export function readOracles(file = ORACLES_FILE): Record<string, OracleRecord> {
  if (!existsSync(file)) return {};
  return oraclesSchema.parse(JSON.parse(readFileSync(file, "utf8")));
}

export function writeOracle(chainId: number, rec: OracleRecord, file = ORACLES_FILE) {
  const all = { ...readOracles(file), [String(chainId)]: rec };
  const sorted = Object.fromEntries(Object.entries(all).sort(([a], [b]) => Number(a) - Number(b)));
  writeFileSync(file, JSON.stringify(sorted, null, 2) + "\n");
}

export interface SeedStock {
  ticker: string;
  /** chainId -> stock token address */
  tokens: Record<number, Address>;
}

const NAMES: Record<string, string> = { NVDA: "NVIDIA Corp.", AAPL: "Apple Inc.", ZM: "Zoom Communications", MSFT: "Microsoft Corp." };

/** priceE8 -> "181.25" (the feed's decimal format, up to 8 decimals) */
export function e8ToDecimal(e8: bigint): string {
  const whole = e8 / 100_000_000n;
  const frac = (e8 % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}

/**
 * The feed's seed file (seeds/config.json format): our tickers with a starting simulation
 * price, each chain that has a PriceOracle, and the stock token on each of those chains.
 * Seeding is idempotent: existing assets keep their (possibly moved) simulation price.
 */
export function buildSeed(stocks: SeedStock[], prices: Record<string, bigint>, oracles: Record<string, OracleRecord>, exchange = "NASDAQ") {
  const chains = FEED_CHAINS.filter((c) => oracles[String(c.chainId)]).map((c) => ({
    chainId: c.chainId,
    name: c.name,
    mode: "evm",
    rpcEnvKey: c.rpcEnv,
    oracleAddress: oracles[String(c.chainId)]!.address,
    explorerUrl: c.explorer,
  }));
  const onChains = new Set<number>(chains.map((c) => c.chainId));
  return {
    assets: stocks.map((s) => {
      const p = prices[s.ticker];
      if (!p) throw new Error(`no starting price for ${s.ticker}`);
      return { symbol: s.ticker, exchange, name: NAMES[s.ticker] ?? s.ticker, providerSymbol: s.ticker, price: e8ToDecimal(p) };
    }),
    chains,
    deployments: stocks.flatMap((s) =>
      Object.entries(s.tokens)
        .filter(([chainId]) => onChains.has(Number(chainId)))
        .map(([chainId, tokenAddress]) => ({ symbol: s.ticker, exchange, chainId: Number(chainId), tokenAddress })),
    ),
  };
}
