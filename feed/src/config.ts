import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseDotenv } from "dotenv";
import type { Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { z } from "zod";

export const FEED_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(FEED_ROOT, "..");
export const ORACLES_FILE = path.join(FEED_ROOT, "oracles.json");

/** Chains the feed publishes to: our three EVM venues (Hedera reads the HTTP API only). */
export const FEED_CHAINS = [
  { chainId: 84532, name: "Base Sepolia", rpcEnv: "BASE_SEPOLIA_RPC_URL", rpcDefault: "https://sepolia.base.org", explorer: "https://sepolia.basescan.org" },
  { chainId: 1301, name: "Unichain Sepolia", rpcEnv: "UNICHAIN_SEPOLIA_RPC_URL", rpcDefault: "https://sepolia.unichain.org", explorer: "https://sepolia.uniscan.xyz" },
  { chainId: 11155111, name: "Sepolia", rpcEnv: "SEPOLIA_RPC_URL", rpcDefault: "https://ethereum-sepolia-rpc.publicnode.com", explorer: "https://sepolia.etherscan.io" },
] as const;
export type FeedChain = (typeof FEED_CHAINS)[number];

const key = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be 0x followed by 64 hex characters");
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);

/**
 * Settings. Precedence: shell environment > feed/.env > contracts/.env > defaults.
 * Push policy (HEARTBEAT_MS, DEVIATION_THRESHOLD_BPS, POLLING_INTERVAL_MS, MAX_PRICE_AGE_SECONDS)
 * only seeds the feed's database on its FIRST start; afterwards change it in the feed dashboard
 * (Settings) or with PATCH /api/v1/settings.
 */
const schema = z.object({
  // signers (contracts/.env). Never printed.
  DEPLOYER_PRIVATE_KEY: key,
  BOT_PRIVATE_KEY: key,
  NOISE_TRADER_PRIVATE_KEY: key.optional(),
  BASE_SEPOLIA_RPC_URL: z.url().optional(),
  UNICHAIN_SEPOLIA_RPC_URL: z.url().optional(),
  SEPOLIA_RPC_URL: z.url().optional(),

  /** where hafidabid/mock-oracle-multichain is cloned; default: next to this repo */
  FEED_DIR: z.string().default(path.resolve(REPO_ROOT, "..", "mock-oracle-multichain")),
  /** wallet that pushes prices (PriceOracle updater role). deployer (default): its own wallet, so feed pushes never
   *  share a nonce with bot trades or noise swaps. bot / noise: only for an oracle whose updater is that wallet. */
  FEED_UPDATER: z.enum(["deployer", "bot", "noise"]).default("deployer"),
  /** PriceOracle maxPriceAge (contract): must stay well above the heartbeat or getPrice() reports stale */
  FEED_ORACLE_MAX_AGE_SEC: int(60, 7 * 86400).default(3600),

  // the feed's own settings, passed through
  PORT: int(1, 65535).default(3000),
  HOST: z.string().default("127.0.0.1"),
  DATABASE_PATH: z.string().default(path.join(REPO_ROOT, "data", "feed-oracle.db")),
  FEEDER_ENABLED: z.enum(["true", "false"]).default("true"),
  POLLING_INTERVAL_MS: int(1000, 3_600_000).default(30_000),
  HEARTBEAT_MS: int(1000, 3_600_000).default(600_000),
  DEVIATION_THRESHOLD_BPS: int(0, 10_000).default(50),
  /** backend staleness of a source observation (not the contract's max age) */
  MAX_PRICE_AGE_SECONDS: int(1, 86_400).default(180),
  /** simulated prices on the real testnets (the market is closed at weekends); disclose this in demos */
  ALLOW_SIMULATION_ONCHAIN: z.enum(["true", "false"]).default("true"),
  TWELVE_DATA_API_KEY: z.string().optional(),
  FINNHUB_API_KEY: z.string().optional(),
  ADMIN_USERNAME: z.string().default("admin"),
  ADMIN_PASSWORD: z.string().min(12).optional(),
  ADMIN_API_KEY: z.string().min(16).optional(),
  SESSION_SECRET: z.string().min(32).optional(),
});
export type FeedEnv = z.infer<typeof schema>;
const KEYS = Object.keys(schema.shape) as (keyof FeedEnv)[];

function readEnvFile(file: string): Record<string, string> {
  return existsSync(file) ? parseDotenv(readFileSync(file)) : {};
}

export function loadFeedEnv(raw: Record<string, string | undefined> = process.env, files = defaultFiles()): FeedEnv {
  const merged: Record<string, string> = {};
  for (const file of [...files].reverse()) {
    const parsed = readEnvFile(file);
    for (const k of KEYS) if (parsed[k]) merged[k] = parsed[k]!;
  }
  for (const k of KEYS) if (raw[k]) merged[k] = raw[k]!;
  const r = schema.safeParse(merged);
  if (!r.success) throw new Error(`Invalid feed configuration:\n${r.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  return r.data;
}

/** feed/.env (overrides), then contracts/.env (signers, RPCs) */
export function defaultFiles(): string[] {
  return [path.join(FEED_ROOT, ".env"), path.join(REPO_ROOT, "contracts", ".env")];
}

export const rpcUrl = (env: FeedEnv, c: FeedChain): string => env[c.rpcEnv] ?? c.rpcDefault;

export function signers(env: FeedEnv) {
  const deployer = privateKeyToAccount(env.DEPLOYER_PRIVATE_KEY as Hex);
  const updaterKey =
    env.FEED_UPDATER === "noise" ? env.NOISE_TRADER_PRIVATE_KEY : env.FEED_UPDATER === "bot" ? env.BOT_PRIVATE_KEY : env.DEPLOYER_PRIVATE_KEY;
  if (!updaterKey) throw new Error(`FEED_UPDATER=${env.FEED_UPDATER} needs its private key in contracts/.env`);
  const updater = privateKeyToAccount(updaterKey as Hex);
  // admin + asset manager = deployer (registers tickers / tokens); updater = the pushing wallet (deployer by default)
  return { deployer, admin: deployer.address, manager: deployer, updater, updaterKey: updaterKey as Hex };
}

const ADMIN_FILE = path.join(REPO_ROOT, "data", "feed-admin.env");

/**
 * Dashboard login + API key + session secret for the feed. From the environment when set,
 * otherwise generated once into data/feed-admin.env (git-ignored) and reused.
 */
export function adminSecrets(env: FeedEnv): { username: string; password: string; apiKey: string; sessionSecret: string; file: string | null } {
  if (env.ADMIN_PASSWORD && env.ADMIN_API_KEY && env.SESSION_SECRET) {
    return { username: env.ADMIN_USERNAME, password: env.ADMIN_PASSWORD, apiKey: env.ADMIN_API_KEY, sessionSecret: env.SESSION_SECRET, file: null };
  }
  let saved = readEnvFile(ADMIN_FILE);
  if (!saved.ADMIN_PASSWORD || !saved.ADMIN_API_KEY || !saved.SESSION_SECRET) {
    saved = {
      ADMIN_PASSWORD: randomBytes(18).toString("base64url"),
      ADMIN_API_KEY: randomBytes(24).toString("hex"),
      SESSION_SECRET: randomBytes(32).toString("hex"),
    };
    mkdirSync(path.dirname(ADMIN_FILE), { recursive: true });
    writeFileSync(ADMIN_FILE, Object.entries(saved).map(([k, v]) => `${k}=${v}`).join("\n") + "\n", { mode: 0o600 });
  }
  return {
    username: env.ADMIN_USERNAME,
    password: env.ADMIN_PASSWORD ?? saved.ADMIN_PASSWORD!,
    apiKey: env.ADMIN_API_KEY ?? saved.ADMIN_API_KEY!,
    sessionSecret: env.SESSION_SECRET ?? saved.SESSION_SECRET!,
    file: ADMIN_FILE,
  };
}

/**
 * The environment the feed process runs with: our signers mapped to its role names, RPC URLs
 * (public defaults when unset, since the feed requires them), and the settings above.
 * DEMO_MODE=false: real EVM chains only (no local simulated chains or demo tickers).
 */
export function feedProcessEnv(env: FeedEnv, admin: ReturnType<typeof adminSecrets>): Record<string, string> {
  const s = signers(env);
  const out: Record<string, string> = {
    PORT: String(env.PORT),
    HOST: env.HOST,
    DATABASE_PATH: env.DATABASE_PATH,
    DEMO_MODE: "false",
    FEEDER_ENABLED: env.FEEDER_ENABLED,
    POLLING_INTERVAL_MS: String(env.POLLING_INTERVAL_MS),
    HEARTBEAT_MS: String(env.HEARTBEAT_MS),
    DEVIATION_THRESHOLD_BPS: String(env.DEVIATION_THRESHOLD_BPS),
    MAX_PRICE_AGE_SECONDS: String(env.MAX_PRICE_AGE_SECONDS),
    ALLOW_SIMULATION_ONCHAIN: env.ALLOW_SIMULATION_ONCHAIN,
    COOKIE_SECURE: "false",
    ADMIN_USERNAME: admin.username,
    ADMIN_PASSWORD: admin.password,
    ADMIN_API_KEY: admin.apiKey,
    SESSION_SECRET: admin.sessionSecret,
    ORACLE_UPDATER_PRIVATE_KEY: s.updaterKey,
    ASSET_MANAGER_PRIVATE_KEY: env.DEPLOYER_PRIVATE_KEY,
    ORACLE_ADMIN_ADDRESS: s.admin,
  };
  for (const c of FEED_CHAINS) out[c.rpcEnv] = rpcUrl(env, c);
  if (env.TWELVE_DATA_API_KEY) out.TWELVE_DATA_API_KEY = env.TWELVE_DATA_API_KEY;
  if (env.FINNHUB_API_KEY) out.FINNHUB_API_KEY = env.FINNHUB_API_KEY;
  return out;
}
