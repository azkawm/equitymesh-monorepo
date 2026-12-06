import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseDotenv } from "dotenv";
import { z } from "zod";
import { BOT_ROOT, CONTRACTS_DIR } from "./paths";

const bool = z.enum(["true", "false"]).transform((v) => v === "true");
const decimal = z.string().regex(/^\d+(\.\d+)?$/, "must be a plain decimal number, e.g. 1.25");
const int = (min: number, max = Number.MAX_SAFE_INTEGER) => z.coerce.number().int().min(min).max(max);

/** Every environment key the bot is allowed to read. Anything else in the .env files is ignored. */
export const envSchema = z.object({
  // secrets + RPCs (normally from contracts/.env)
  BOT_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be 0x followed by 64 hex characters"),
  BASE_SEPOLIA_RPC_URL: z.url().optional(),
  UNICHAIN_SEPOLIA_RPC_URL: z.url().optional(),
  SEPOLIA_RPC_URL: z.url().optional(),
  /** Hedera JSON-RPC relay; only used when contracts/deployments/296.json exists. Default: Hashio. */
  HEDERA_TESTNET_RPC_URL: z.url().optional(),

  // database (packages/db): every cycle is also written to SQLite for the API / dashboard.
  // Unset URL = <repo>/data/equitymesh.db. A database error never stops trading (cycles.jsonl stays).
  DB_ENABLED: bool.default(true),
  DATABASE_URL: z.string().min(1).optional(),
  DATABASE_AUTH_TOKEN: z.string().min(1).optional(),

  // execution
  DRY_RUN: bool.default(true),
  CYCLE_INTERVAL_SEC: int(1).default(15),
  REFERENCE_CHAIN_ID: int(1).default(84532),
  /** Stocks to trade (tickers), comma-separated. Unset = every stock in the deployment files. */
  STOCKS: z
    .string()
    .regex(/^[A-Z0-9]{1,8}(,[A-Z0-9]{1,8})*$/, "comma-separated tickers, e.g. NVDA,AAPL")
    .optional(),
  /** enforce = trade only during the US regular session (NYSE calendar); off = ignore it (testnet demos). */
  MARKET_HOURS: z.enum(["enforce", "off"]).default("enforce"),

  // reference price for the risk engine: price API (default) or each chain's MockOracle.
  // equity-oracle: GET <base>/api/v1/prices/symbol/<PRICE_API_EXCHANGE>/<TICKER> (the team's price feed,
  // default base http://127.0.0.1:3000); torontox: GET <base>/<TICKER> (default: the local stub).
  PRICE_SOURCE: z.enum(["api", "onchain"]).default("api"),
  PRICE_API_FORMAT: z.enum(["equity-oracle", "torontox"]).default("equity-oracle"),
  PRICE_API_BASE_URL: z.url().optional(),
  PRICE_API_EXCHANGE: z.string().regex(/^[A-Z0-9]{1,20}$/, "upper-case exchange code, e.g. NASDAQ").default("NASDAQ"),
  PRICE_API_QUOTE: z.string().min(1).default("USD"),

  // ENS (docs/ENS.md): the bot writes its own status record on bot.<fleet>.eth (Sepolia). on = it sends that transaction.
  ENS_STATUS: z.enum(["on", "off"]).default("off"),
  ENS_STATUS_INTERVAL_SEC: int(60).default(600),

  // risk policy (BOT_SPEC.md section 6). Amounts are whole quote tokens (USD).
  MIN_NET_PROFIT: decimal.default("1"),
  MAX_NOTIONAL: decimal.default("20000"),
  MAX_ORACLE_AGE_SEC: int(1).default(3600),
  MAX_API_PRICE_AGE_SEC: int(1).default(600),
  MAX_POOL_ORACLE_DEVIATION_BPS: int(0, 10_000).default(1000),
  MAX_SLIPPAGE_BPS: int(0, 10_000).default(50),
  REBALANCE_RESERVE_BPS: int(0, 10_000).default(10),
  DEADLINE_SEC: int(1).default(120),
  APPROVAL_MAX_AGE_SEC: int(1).default(15),

  // failed-leg policy / circuit breaker
  MAX_RETRY_LOSS: decimal.default("5"),
  MAX_DAILY_LOSS: decimal.default("25"),
  MAX_CONSECUTIVE_FAILED: int(1).default(3),
  MIN_INVENTORY_QUOTE: decimal.default("10000"),
  /** Per stock and chain, valued at the reference price (USD). */
  MIN_INVENTORY_STOCK_VALUE: decimal.default("10000"),
});

export type Env = z.infer<typeof envSchema>;
const ENV_KEYS = Object.keys(envSchema.shape) as (keyof Env)[];

/**
 * Keys from earlier deployments (mUSD, then mIDR / MTLA). Ignoring them silently would drop an
 * operator override, so they are rejected with a hint.
 */
export const RENAMED_ENV_KEYS: Record<string, string> = {
  MIN_NET_PROFIT_USD: "use MIN_NET_PROFIT (whole USD)",
  MAX_NOTIONAL_USD: "use MAX_NOTIONAL (whole USD)",
  MAX_RETRY_LOSS_USD: "use MAX_RETRY_LOSS (whole USD)",
  MAX_DAILY_LOSS_USD: "use MAX_DAILY_LOSS (whole USD)",
  MIN_INVENTORY_USD: "use MIN_INVENTORY_QUOTE (whole USD)",
  MIN_INVENTORY_STOCK: "use MIN_INVENTORY_STOCK_VALUE (USD value per stock)",
  PRICE_API_URL: "use PRICE_API_BASE_URL (the bot appends /<TICKER>)",
  PRICE_API_ASSET: "removed: tickers come from the deployment files (filter with STOCKS)",
  MARKET_SESSION: "removed: the session comes from the US market calendar (MARKET_HOURS=enforce|off)",
};

/**
 * Validates raw key/value pairs. Empty strings count as "not set" so that
 * `BASE_SEPOLIA_RPC_URL=` in a .env file falls back to the default.
 */
export function parseEnv(raw: Record<string, string | undefined>): Env {
  const legacy = Object.keys(RENAMED_ENV_KEYS).filter((k) => raw[k]?.trim());
  if (legacy.length > 0) {
    const hints = legacy.map((k) => `  - ${k}: ${RENAMED_ENV_KEYS[k]}`).join("\n");
    throw new Error(`Outdated bot settings found, update your .env:\n${hints}`);
  }
  const picked: Record<string, string> = {};
  for (const key of ENV_KEYS) {
    const value = raw[key]?.trim();
    if (value) picked[key] = value;
  }
  const result = envSchema.safeParse(picked);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid bot configuration:\n${issues}`);
  }
  return result.data;
}

export interface LoadedEnv {
  env: Env;
  /** .env files that were found and read, in precedence order (highest first) */
  files: string[];
}

/**
 * Reads bot/.env and contracts/.env WITHOUT touching process.env, so keys the bot does not
 * need (deployer / noise-trader private keys) never enter this process's environment.
 * Precedence: shell environment > bot/.env > contracts/.env (or SECRETS_ENV_FILE).
 */
export function loadEnv(): LoadedEnv {
  const secretsFile = process.env.SECRETS_ENV_FILE ?? path.join(CONTRACTS_DIR, ".env");
  const candidates = [path.join(BOT_ROOT, ".env"), secretsFile];
  const files = candidates.filter((f) => existsSync(f));

  const merged: Record<string, string | undefined> = {};
  for (const file of [...files].reverse()) {
    Object.assign(merged, parseDotenv(readFileSync(file)));
  }
  for (const key of ENV_KEYS) {
    if (process.env[key] !== undefined) merged[key] = process.env[key];
  }
  return { env: parseEnv(merged), files };
}
