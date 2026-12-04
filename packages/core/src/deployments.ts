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

/** Uniswap v4 chains: contracts/deployments/<chainId>.json, written by DeployEquityMesh.s.sol / AddStock.s.sol. */
export const v4ChainDeploymentSchema = z.object({
  schemaVersion: z.literal(DEPLOYMENT_SCHEMA_VERSION),
  /** absent in files written by the Foundry scripts */
  venueType: z.literal("uniswap-v4").default("uniswap-v4"),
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

const hederaId = z.string().regex(/^\d+\.\d+\.\d+$/, "not a Hedera id (0.0.x)");
const uintString = z.string().regex(/^\d+$/, "integer string");

const saucerStockSchema = z.object({
  ticker: z.string().min(1),
  /** HTS token, EVM (long-zero) address */
  stockToken: address,
  stockTokenId: hederaId,
  stockSymbol: z.string().min(1),
  stockDecimals: z.number().int(),
  stockOracle: address,
  /** ERC-8056 companion (StockUIMultiplier) for the HTS token */
  uiCompanion: address,
  /** SaucerSwap V2 pool contract */
  pool: address,
  currency0: address,
  currency1: address,
  stockIsCurrency0: z.boolean(),
  addedAtBlock: z.number().int(),
});

/**
 * Hedera (SaucerSwap V2, a Uniswap v3 fork) chains: contracts/deployments/296.json, written by the
 * hedera/ deploy script. No hook: pause and per-swap limits are bot-side settings (venueLimits).
 */
export const saucerChainDeploymentSchema = z.object({
  schemaVersion: z.literal(DEPLOYMENT_SCHEMA_VERSION),
  venueType: z.literal("saucerswap-v2"),
  chainId: z.number().int(),
  chainName: z.string(),
  rpcAlias: z.string(),
  deployedAtBlock: z.number().int(),
  deployer: address,
  deployerAccountId: hederaId,
  bot: address,
  noiseTrader: address,
  quoteToken: address,
  quoteTokenId: hederaId,
  quoteSymbol: z.string().min(1),
  quoteDecimals: z.number().int(),
  /** native gas token / USD MockOracle (HBAR on Hedera), 8 decimals; named like the EVM chains' ETH oracle */
  ethOracle: address,
  nativeSymbol: z.string().min(1),
  saucerswap: z.object({ factory: address, swapRouter: address, quoterV2: address, positionManager: address }),
  lpFee: z.number().int(),
  tickSpacing: z.number().int(),
  /** bot-side venue limits (no hook): quote in mUSDT raw units, stock in the stock token's raw units; "0" = unlimited */
  venueLimits: z.object({ paused: z.boolean(), maxQuotePerSwap: uintString, maxStockPerSwap: uintString }),
  tickers: z.array(z.string().min(1)),
  stocks: z.record(z.string(), saucerStockSchema),
});

export const chainDeploymentSchema = z.union([saucerChainDeploymentSchema, v4ChainDeploymentSchema]);

export type V4ChainDeployment = z.infer<typeof v4ChainDeploymentSchema>;
export type SaucerChainDeployment = z.infer<typeof saucerChainDeploymentSchema>;
export type ChainDeployment = V4ChainDeployment | SaucerChainDeployment;

/**
 * One stock's pool on one chain plus the shared contracts: the view the monitor, risk engine
 * and executor work with (one "market" = one stock across all venues).
 */
export type V4Deployment = Omit<V4ChainDeployment, "schemaVersion" | "tickers" | "stocks"> & z.infer<typeof stockSchema>;
export type SaucerDeployment = Omit<SaucerChainDeployment, "schemaVersion" | "tickers" | "stocks"> & z.infer<typeof saucerStockSchema>;
export type Deployment = V4Deployment | SaucerDeployment;

export const isSaucer = <T extends { venueType: string }>(d: T): d is Extract<T, { venueType: "saucerswap-v2" }> =>
  d.venueType === "saucerswap-v2";

/** Pool identifier used in logs and the database: the v4 PoolId, or the SaucerSwap pool address. */
export function poolIdOf(d: Deployment): Hex {
  return d.venueType === "saucerswap-v2" ? (d.pool.toLowerCase() as Hex) : d.poolId;
}

export interface PoolKey {
  currency0: Address;
  currency1: Address;
  fee: number;
  tickSpacing: number;
  hooks: Address;
}

export function poolKeyOf(d: V4Deployment): PoolKey {
  return { currency0: d.currency0, currency1: d.currency1, fee: d.lpFee, tickSpacing: d.tickSpacing, hooks: d.hook };
}

/** The `ticker` pool on this chain, or null when the stock is not deployed here. */
export function stockDeployment(c: ChainDeployment, ticker: string): Deployment | null {
  const s = c.stocks[ticker];
  if (!s) return null;
  const { schemaVersion: _v, tickers: _t, stocks: _s, ...shared } = c;
  return { ...shared, ...s } as Deployment;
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
