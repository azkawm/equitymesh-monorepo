import { DEPLOYMENTS_DIR, loadDeployment, type ChainDeployment } from "@equitymesh/core/deployments";
import { parse as parseDotenv } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getAddress, keccak256, toBytes, type Address, type Chain, type Hex } from "viem";
import { baseSepolia, hederaTestnet, sepolia, unichainSepolia } from "viem/chains";
import { z } from "zod";

const INDEXER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = path.resolve(INDEXER_ROOT, "..");

/**
 * Venues (same as the bot). Confirmations: stay this many blocks behind the head (reorg safety).
 * RPC: INDEXER_<CHAIN>_RPC_URL, else the bot's <CHAIN>_RPC_URL, else the public default. The
 * indexer needs eth_getLogs over OLD blocks, which some endpoints refuse (thyme.sh public keeps
 * 128 blocks, publicnode prunes); when the chosen RPC refuses history the indexer switches to
 * the public default if that differs. sepolia.unichain.org serves full history (1000 blocks/call).
 * Hedera (SaucerSwap V2) is indexed only once contracts/deployments/296.json exists; Hashio serves
 * eth_getLogs over old blocks (5000-block spans) and Hedera blocks are final.
 */
export const CHAINS = [
  { chain: baseSepolia, indexerRpcEnv: "INDEXER_BASE_SEPOLIA_RPC_URL", rpcEnv: "BASE_SEPOLIA_RPC_URL", rpcDefault: "https://sepolia.base.org", confirmations: 10 },
  { chain: unichainSepolia, indexerRpcEnv: "INDEXER_UNICHAIN_SEPOLIA_RPC_URL", rpcEnv: "UNICHAIN_SEPOLIA_RPC_URL", rpcDefault: "https://sepolia.unichain.org", confirmations: 10 },
  { chain: sepolia, indexerRpcEnv: "INDEXER_SEPOLIA_RPC_URL", rpcEnv: "SEPOLIA_RPC_URL", rpcDefault: "https://ethereum-sepolia-rpc.publicnode.com", confirmations: 3 },
  { chain: hederaTestnet, indexerRpcEnv: "INDEXER_HEDERA_TESTNET_RPC_URL", rpcEnv: "HEDERA_TESTNET_RPC_URL", rpcDefault: "https://testnet.hashio.io/api", confirmations: 1 },
] as const;

const int = (min: number) => z.coerce.number().int().min(min);

const envSchema = z.object({
  BASE_SEPOLIA_RPC_URL: z.url().optional(),
  UNICHAIN_SEPOLIA_RPC_URL: z.url().optional(),
  SEPOLIA_RPC_URL: z.url().optional(),
  HEDERA_TESTNET_RPC_URL: z.url().optional(),
  INDEXER_BASE_SEPOLIA_RPC_URL: z.url().optional(),
  INDEXER_UNICHAIN_SEPOLIA_RPC_URL: z.url().optional(),
  INDEXER_SEPOLIA_RPC_URL: z.url().optional(),
  INDEXER_HEDERA_TESTNET_RPC_URL: z.url().optional(),
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_AUTH_TOKEN: z.string().min(1).optional(),
  /** chain ids to index, comma-separated; unset = every chain with a deployment file */
  INDEXER_CHAINS: z.string().regex(/^\d+(,\d+)*$/).optional(),
  INDEXER_POLL_SEC: int(1).default(6),
  /** blocks per eth_getLogs call; halves automatically when an RPC refuses the range */
  INDEXER_MAX_RANGE: int(1).default(2_000),
  /** overrides every chain's confirmation depth */
  INDEXER_CONFIRMATIONS: int(0).optional(),
  /**
   * team price feed oracles: "84532=0xabc...,1301=0xdef...@12345" (optional @start block).
   * Unset = feed/oracles.json (written by `npm run feed:deploy`); "none" = do not index the feed.
   */
  PRICE_FEED_ORACLES: z.string().optional(),
  /** exchange in the feed's asset ids (keccak256("EQUITY:<EXCHANGE>:<TICKER>")) */
  PRICE_API_EXCHANGE: z.string().regex(/^[A-Z0-9]{2,16}$/).default("NASDAQ"),
  DEPLOYMENTS_DIR: z.string().optional(),
});
export type IndexerEnv = z.infer<typeof envSchema>;
const ENV_KEYS = Object.keys(envSchema.shape) as (keyof IndexerEnv)[];

/**
 * Reads indexer/.env, then contracts/.env, keeping ONLY the keys above (RPC URLs, database,
 * indexer settings): private keys in those files never enter this process.
 * Precedence: shell environment > indexer/.env > contracts/.env.
 */
export function loadIndexerEnv(raw: Record<string, string | undefined> = process.env): { env: IndexerEnv; files: string[] } {
  const files = [path.join(INDEXER_ROOT, ".env"), path.join(REPO_ROOT, "contracts", ".env")].filter((f) => existsSync(f));
  const merged: Record<string, string | undefined> = {};
  for (const file of [...files].reverse()) {
    const parsed = parseDotenv(readFileSync(file));
    for (const k of ENV_KEYS) if (parsed[k] !== undefined && parsed[k] !== "") merged[k] = parsed[k];
  }
  for (const k of ENV_KEYS) if (raw[k] !== undefined && raw[k] !== "") merged[k] = raw[k];
  const r = envSchema.safeParse(merged);
  if (!r.success) {
    throw new Error(`Invalid indexer configuration:\n${r.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  }
  return { env: r.data, files };
}

// ---------------------------------------------------------------------------------------------
// what to index on one chain
// ---------------------------------------------------------------------------------------------

export type AddressRole =
  | { kind: "hook" }
  | { kind: "router" }
  | { kind: "eth-oracle"; symbol: string }
  | { kind: "stock-oracle"; ticker: string }
  | { kind: "feed-oracle" }
  /** SaucerSwap V2 (Uniswap v3) pool contract: Initialize / Swap / Mint / Burn */
  | { kind: "v3-pool"; ticker: string };

export interface PoolInfo {
  ticker: string;
  stockIsCurrency0: boolean;
  /** native decimals of the stock token (18 on the v4 chains, 8 for Hedera HTS) */
  stockDecimals: number;
}

/** One eth_getLogs filter with its own cursor. */
export interface Stream {
  /** stable cursor key, e.g. "logs@39123456" or "init@39123456" */
  key: string;
  addresses: Address[];
  /** topic filter (Initialize for our pool ids) or undefined for every event of `addresses` */
  topics?: (Hex | Hex[] | null)[];
  fromBlock: number;
  /** Initialize streams: the pools to find; the stream stops once all of them are indexed */
  poolIds?: Hex[];
}

export interface ChainPlan {
  chainId: number;
  name: string;
  chain: Chain;
  rpcUrl: string;
  /** where rpcUrl came from */
  rpcSource: "indexer" | "shared" | "public";
  /** public RPC to switch to when rpcUrl refuses historical queries (undefined when rpcUrl is it) */
  fallbackRpcUrl?: string;
  confirmations: number;
  deployment: ChainDeployment;
  roles: Map<string, AddressRole>;
  pools: Map<string, PoolInfo>;
  /** feed asset id -> ticker */
  feedAssets: Map<string, string>;
  bot: Address;
  noiseTrader: Address;
  streams: Stream[];
}

export const lower = (a: string) => a.toLowerCase();

export function feedAssetId(ticker: string, exchange: string): Hex {
  return keccak256(toBytes(`EQUITY:${exchange}:${ticker}`));
}

/** "84532=0xabc,1301=0xdef@123" -> Map(chainId -> { address, fromBlock? }) */
export function parseFeedOracles(spec: string | undefined): Map<number, { address: Address; fromBlock?: number }> {
  const out = new Map<number, { address: Address; fromBlock?: number }>();
  if (!spec) return out;
  for (const part of spec.split(",").map((s) => s.trim()).filter(Boolean)) {
    const m = /^(\d+)=(0x[0-9a-fA-F]{40})(?:@(\d+))?$/.exec(part);
    if (!m) throw new Error(`PRICE_FEED_ORACLES: cannot read "${part}" (expected <chainId>=<address>[@<startBlock>])`);
    out.set(Number(m[1]), { address: getAddress(m[2]!), fromBlock: m[3] ? Number(m[3]) : undefined });
  }
  return out;
}

/**
 * Builds the streams for one chain from its deployment file. Addresses that start at the same
 * block share one getLogs stream, so a stock added later (AddStock.s.sol) gets its own stream
 * from its own start block and nothing already indexed is re-read.
 */
export function planChain(
  def: (typeof CHAINS)[number],
  deployment: ChainDeployment,
  env: IndexerEnv,
  feed?: { address: Address; fromBlock?: number },
): ChainPlan {
  const roles = new Map<string, AddressRole>();
  const pools = new Map<string, PoolInfo>();
  const starts = new Map<number, Address[]>();
  const inits = new Map<number, Hex[]>();
  const addAt = (block: number, a: Address) => starts.set(block, [...(starts.get(block) ?? []), a]);

  roles.set(lower(deployment.ethOracle), {
    kind: "eth-oracle",
    symbol: deployment.venueType === "saucerswap-v2" ? deployment.nativeSymbol : "ETH",
  });
  addAt(deployment.deployedAtBlock, deployment.ethOracle);
  if (deployment.venueType === "uniswap-v4") {
    roles.set(lower(deployment.hook), { kind: "hook" });
    roles.set(lower(deployment.router), { kind: "router" });
    addAt(deployment.deployedAtBlock, deployment.hook);
    addAt(deployment.deployedAtBlock, deployment.router);
  }

  const feedAssets = new Map<string, string>();
  for (const ticker of deployment.tickers) {
    feedAssets.set(lower(feedAssetId(ticker, env.PRICE_API_EXCHANGE)), ticker);
    if (deployment.venueType === "saucerswap-v2") {
      // a v3 pool emits its own Initialize / Swap / Mint / Burn: one address stream, no init stream
      const s = deployment.stocks[ticker]!;
      roles.set(lower(s.stockOracle), { kind: "stock-oracle", ticker });
      roles.set(lower(s.pool), { kind: "v3-pool", ticker });
      pools.set(lower(s.pool), { ticker, stockIsCurrency0: s.stockIsCurrency0, stockDecimals: s.stockDecimals });
      addAt(s.addedAtBlock, s.stockOracle);
      addAt(s.addedAtBlock, s.pool);
      continue;
    }
    const s = deployment.stocks[ticker]!;
    roles.set(lower(s.stockOracle), { kind: "stock-oracle", ticker });
    pools.set(lower(s.poolId), { ticker, stockIsCurrency0: s.stockIsCurrency0, stockDecimals: s.stockDecimals });
    addAt(s.addedAtBlock, s.stockOracle);
    inits.set(s.addedAtBlock, [...(inits.get(s.addedAtBlock) ?? []), s.poolId]);
  }
  if (feed) {
    roles.set(lower(feed.address), { kind: "feed-oracle" });
    addAt(feed.fromBlock ?? deployment.deployedAtBlock, feed.address);
  }

  const streams: Stream[] = [
    ...[...starts].sort(([a], [b]) => a - b).map(([block, addresses]) => ({ key: `logs@${block}`, addresses, fromBlock: block })),
    // PoolManager Initialize for our pool ids. The recorded block is when forge SIMULATED the
    // script; the transactions land later (minutes later on Sepolia with --slow), so read forward
    // until every pool of the group is found, then the stream stops.
    ...[...inits].map(([block, ids]) => ({
      key: `init@${block}`,
      addresses: [(deployment as Extract<ChainDeployment, { venueType: "uniswap-v4" }>).poolManager],
      topics: [null, ids] as (Hex | Hex[] | null)[],
      fromBlock: block,
      poolIds: ids,
    })),
  ];

  const rpcUrl = env[def.indexerRpcEnv] ?? env[def.rpcEnv] ?? def.rpcDefault;
  return {
    chainId: def.chain.id,
    name: def.chain.name,
    chain: def.chain,
    rpcUrl,
    rpcSource: env[def.indexerRpcEnv] ? "indexer" : env[def.rpcEnv] ? "shared" : "public",
    fallbackRpcUrl: rpcUrl === def.rpcDefault ? undefined : def.rpcDefault,
    confirmations: env.INDEXER_CONFIRMATIONS ?? def.confirmations,
    deployment,
    roles,
    pools,
    feedAssets,
    bot: deployment.bot,
    noiseTrader: deployment.noiseTrader,
    streams,
  };
}

/** PriceOracles recorded by the feed/ launcher (feed/oracles.json): chainId -> { address, fromBlock }. */
export function feedOraclesFromFile(file = path.join(REPO_ROOT, "feed", "oracles.json")): Map<number, { address: Address; fromBlock?: number }> {
  const out = new Map<number, { address: Address; fromBlock?: number }>();
  if (!existsSync(file)) return out;
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, { address?: string; fromBlock?: number }>;
  for (const [id, r] of Object.entries(raw)) {
    if (!r.address || !/^0x[0-9a-fA-F]{40}$/.test(r.address)) throw new Error(`${file}: chain ${id} has no valid address`);
    out.set(Number(id), { address: getAddress(r.address), fromBlock: r.fromBlock });
  }
  return out;
}

function feedOracles(env: IndexerEnv): Map<number, { address: Address; fromBlock?: number }> {
  if (env.PRICE_FEED_ORACLES?.trim().toLowerCase() === "none") return new Map();
  return env.PRICE_FEED_ORACLES ? parseFeedOracles(env.PRICE_FEED_ORACLES) : feedOraclesFromFile();
}

/** Every chain with a deployment file (optionally filtered by INDEXER_CHAINS). */
export function planChains(env: IndexerEnv): ChainPlan[] {
  const dir = env.DEPLOYMENTS_DIR ?? DEPLOYMENTS_DIR;
  const wanted = env.INDEXER_CHAINS?.split(",").map(Number);
  const feeds = feedOracles(env);
  const plans: ChainPlan[] = [];
  for (const def of CHAINS) {
    if (wanted && !wanted.includes(def.chain.id)) continue;
    if (!existsSync(path.join(dir, `${def.chain.id}.json`))) continue;
    plans.push(planChain(def, loadDeployment(def.chain.id, dir), env, feeds.get(def.chain.id)));
  }
  if (plans.length === 0) throw new Error(`no deployment files to index in ${dir}`);
  return plans;
}
