import { readFileSync } from "node:fs";
import path from "node:path";
import { getAddress, type Address, type Hex } from "viem";
import { z } from "zod";
import { fileURLToPath } from "node:url";

/** <repo>/contracts/deployments, the files DeploymentLib.sol writes. */
export const DEPLOYMENTS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../contracts/deployments");

const address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "not an address")
  .transform((a) => getAddress(a));
const bytes32 = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, "not bytes32")
  .transform((h) => h as Hex);

/** Schema version written by contracts/script/utils/DeploymentLib.sol (3 = several stocks per chain). */
export const DEPLOYMENT_SCHEMA_VERSION = 3;

const stockSchema = z.object({
  ticker: z.string().min(1),
  stockToken: address,
  stockSymbol: z.string().min(1),
  stockDecimals: z.number().int(),
  stockOracle: address,
  poolId: bytes32,
  currency0: address,
  currency1: address,
  stockIsCurrency0: z.boolean(),
  addedAtBlock: z.number().int(),
});

/** Shape of contracts/deployments/<chainId>.json, written by DeployEquityMesh.s.sol / AddStock.s.sol. */
export const chainDeploymentSchema = z.object({
  schemaVersion: z.literal(DEPLOYMENT_SCHEMA_VERSION),
  chainId: z.number().int(),
  chainName: z.string(),
  rpcAlias: z.string(),
  deployedAtBlock: z.number().int(),
  deployer: address,
  bot: address,
  noiseTrader: address,
  poolManager: address,
  quoter: address,
  stateView: address,
  quoteToken: address,
  quoteSymbol: z.string().min(1),
  quoteDecimals: z.number().int(),
  ethOracle: address,
  hook: address,
  router: address,
  lpFee: z.number().int(),
  tickSpacing: z.number().int(),
  tickers: z.array(z.string().min(1)),
  stocks: z.record(z.string(), stockSchema),
});

export type ChainDeployment = z.infer<typeof chainDeploymentSchema>;

/**
 * One stock's pool on one chain plus the shared contracts: the view the monitor, risk engine
 * and executor work with (one "market" = one stock across all venues).
 */
export type Deployment = Omit<ChainDeployment, "schemaVersion" | "tickers" | "stocks"> & z.infer<typeof stockSchema>;

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

export function poolKeyOf(d: Deployment): PoolKey {
  return { currency0: d.currency0, currency1: d.currency1, fee: d.lpFee, tickSpacing: d.tickSpacing, hooks: d.hook };
}

/** The `ticker` pool on this chain, or null when the stock is not deployed here. */
export function stockDeployment(c: ChainDeployment, ticker: string): Deployment | null {
  const s = c.stocks[ticker];
  if (!s) return null;
  const { schemaVersion: _v, tickers: _t, stocks: _s, ...shared } = c;
  return { ...shared, ...s };
}

export function loadDeployment(chainId: number, dir = DEPLOYMENTS_DIR): ChainDeployment {
  const file = path.join(dir, `${chainId}.json`);
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`Cannot read deployment file ${file}: ${(err as Error).message}`);
  }
  if (raw && typeof raw === "object" && (raw as { schemaVersion?: unknown }).schemaVersion !== DEPLOYMENT_SCHEMA_VERSION) {
    throw new Error(
      `Deployment file ${file} is an older single-stock deployment (schema ${String((raw as { schemaVersion?: unknown }).schemaVersion ?? "2 or earlier")}); ` +
        `redeploy with script/DeployEquityMesh.s.sol`,
    );
  }
  const result = chainDeploymentSchema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid deployment file ${file}:\n${issues}`);
  }
  const d = result.data;
  if (d.chainId !== chainId) {
    throw new Error(`Deployment file ${file} is for chain ${d.chainId}, expected ${chainId}`);
  }
  const keys = Object.keys(d.stocks).sort();
  if (keys.join(",") !== [...d.tickers].sort().join(",")) {
    throw new Error(`Deployment file ${file}: "tickers" (${d.tickers.join(", ")}) does not match "stocks" (${keys.join(", ")})`);
  }
  for (const [ticker, s] of Object.entries(d.stocks)) {
    if (s.ticker !== ticker) throw new Error(`Deployment file ${file}: stocks.${ticker}.ticker is ${s.ticker}`);
    if (s.currency0.toLowerCase() >= s.currency1.toLowerCase()) {
      throw new Error(`Deployment file ${file}: ${ticker} currency0 must sort below currency1`);
    }
    const pair = [s.currency0, s.currency1].map((a) => a.toLowerCase()).sort().join();
    if (pair !== [s.stockToken, d.quoteToken].map((a) => a.toLowerCase()).sort().join()) {
      throw new Error(`Deployment file ${file}: ${ticker} pool currencies are not ${s.stockSymbol} / ${d.quoteSymbol}`);
    }
  }
  return d;
}
