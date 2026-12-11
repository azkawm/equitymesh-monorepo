import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseDotenv } from "dotenv";
import type { Chain } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { z } from "zod";
import { CHAIN_DEFS, rpcUrlFor } from "../config/chains";
import { loadDeployment, poolKeyOf, stockDeployment, type PoolKey, type V4Deployment } from "../config/deployments";
import type { Env } from "../config/env";
import { BOT_ROOT, CONTRACTS_DIR } from "../config/paths";
import { DEFAULT_PRICE_API_BASE_URL } from "../price/priceApi";

/**
 * Noise trader settings. Read from the same files as the bot (shell env > bot/.env > contracts/.env)
 * but it picks ONLY its own keys: the bot and deployer keys never enter this process, and the bot
 * never sees the noise trader's key.
 *
 *   NOISE_MODE  off (default): idle, sends nothing | dry: plan + simulate, sends nothing | live: sends swaps
 *   NOISE_UNTIL ISO time with offset, e.g. 2026-12-10T23:59:59+07:00. Required for live; after it, idle.
 */

const decimal = z.string().regex(/^\d+(\.\d+)?$/, "must be a plain decimal number, e.g. 0.05");
const int = (min: number, max = Number.MAX_SAFE_INTEGER) => z.coerce.number().int().min(min).max(max);

export const noiseEnvSchema = z
  .object({
    NOISE_TRADER_PRIVATE_KEY: z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be 0x followed by 64 hex characters").optional(),
    BASE_SEPOLIA_RPC_URL: z.url().optional(),
    UNICHAIN_SEPOLIA_RPC_URL: z.url().optional(),
    SEPOLIA_RPC_URL: z.url().optional(),

    NOISE_MODE: z.enum(["off", "dry", "live"]).default("off"),
    NOISE_UNTIL: z.iso.datetime({ offset: true }).optional(),
    /** chain ids, comma-separated; unset = every Uniswap v4 chain */
    NOISE_CHAINS: z.string().regex(/^\d+(,\d+)*$/, "comma-separated chain ids, e.g. 84532,1301").optional(),
    /** tickers, comma-separated; unset = every stock on the chain */
    NOISE_STOCKS: z.string().regex(/^[A-Z0-9]{1,8}(,[A-Z0-9]{1,8})*$/, "comma-separated tickers, e.g. NVDA,AAPL").optional(),
    /** pause after a push and the bot's answer, before the next chain's push: random in [min, max] */
    NOISE_MIN_PAUSE_SEC: int(10).default(180),
    NOISE_MAX_PAUSE_SEC: int(10).default(600),
    /** the bot has answered a push once that stock's gap across chains is below this ... */
    NOISE_SETTLE_GAP_BPS: int(1, 2_000).default(100),
    /** ... or after this long (bot DRY_RUN, breaker open, gas too high): then the cycle moves on */
    NOISE_SETTLE_TIMEOUT_SEC: int(30).default(600),
    /** size of a push, away from the reference price: random in [min, max] bps, either direction */
    NOISE_MIN_PUSH_BPS: int(1, 2_000).default(350),
    NOISE_MAX_PUSH_BPS: int(1, 2_000).default(450),
    /** skip a push while the chain's gas price is above this */
    NOISE_MAX_GAS_GWEI: decimal.default("0.05"),
    /** stop sending on a chain once the wallet's ETH is below this */
    NOISE_MIN_ETH: decimal.default("0.002"),
    NOISE_SLIPPAGE_BPS: int(0, 2_000).default(100),

    PRICE_API_BASE_URL: z.url().optional(),
    PRICE_API_EXCHANGE: z.string().regex(/^[A-Z0-9]{1,20}$/, "upper-case exchange code, e.g. NASDAQ").default("NASDAQ"),
    /** a reference price older than this is not used (same default as the bot) */
    MAX_API_PRICE_AGE_SEC: int(1).default(600),
  })
  .superRefine((e, ctx) => {
    if (e.NOISE_MIN_PAUSE_SEC > e.NOISE_MAX_PAUSE_SEC) {
      ctx.addIssue({ code: "custom", path: ["NOISE_MIN_PAUSE_SEC"], message: "must not exceed NOISE_MAX_PAUSE_SEC" });
    }
    if (e.NOISE_MIN_PUSH_BPS > e.NOISE_MAX_PUSH_BPS) {
      ctx.addIssue({ code: "custom", path: ["NOISE_MIN_PUSH_BPS"], message: "must not exceed NOISE_MAX_PUSH_BPS" });
    }
    if (e.NOISE_MODE !== "off" && !e.NOISE_TRADER_PRIVATE_KEY) {
      ctx.addIssue({ code: "custom", path: ["NOISE_TRADER_PRIVATE_KEY"], message: `is required for NOISE_MODE=${e.NOISE_MODE}` });
    }
    if (e.NOISE_MODE === "live" && !e.NOISE_UNTIL) {
      ctx.addIssue({ code: "custom", path: ["NOISE_UNTIL"], message: "is required for NOISE_MODE=live (when to stop)" });
    }
  });

export type NoiseEnv = z.infer<typeof noiseEnvSchema>;
const NOISE_KEYS = Object.keys(noiseEnvSchema.shape) as (keyof NoiseEnv)[];

/** Validates raw key/value pairs; empty strings count as "not set". Only noise keys are picked. */
export function parseNoiseEnv(raw: Record<string, string | undefined>): NoiseEnv {
  const picked: Record<string, string> = {};
  for (const key of NOISE_KEYS) {
    const value = raw[key]?.trim();
    if (value) picked[key] = value;
  }
  const result = noiseEnvSchema.safeParse(picked);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n");
    throw new Error(`Invalid noise trader configuration:\n${issues}`);
  }
  return result.data;
}

/** Reads bot/.env and contracts/.env without touching process.env (like the bot's loadEnv). */
export function loadNoiseEnv(): NoiseEnv {
  const secretsFile = process.env.SECRETS_ENV_FILE ?? path.join(CONTRACTS_DIR, ".env");
  const files = [path.join(BOT_ROOT, ".env"), secretsFile].filter((f) => existsSync(f));
  const merged: Record<string, string | undefined> = {};
  for (const file of [...files].reverse()) Object.assign(merged, parseDotenv(readFileSync(file)));
  for (const key of NOISE_KEYS) if (process.env[key] !== undefined) merged[key] = process.env[key];
  return parseNoiseEnv(merged);
}

/** One stock pool on one chain. */
export interface NoisePoolConfig {
  ticker: string;
  deployment: V4Deployment;
  poolKey: PoolKey;
}

/** One chain the noise trader pushes. */
export interface NoiseChain {
  chain: Chain;
  chainId: number;
  name: string;
  rpcUrl: string;
  quoteSymbol: string;
  pools: NoisePoolConfig[];
}

export interface NoiseConfig {
  env: NoiseEnv;
  /** null when NOISE_MODE=off */
  account: PrivateKeyAccount | null;
  /** where the noise trader pushes prices (NOISE_CHAINS, default: every EVM chain) */
  chains: NoiseChain[];
  /** every EVM chain with our pools: the gap the bot trades is measured across all of them */
  watchChains: NoiseChain[];
  until: Date | null;
  priceApiBaseUrl: string;
  maxGasPriceWei: bigint;
  minEthWei: bigint;
}

/** Decimal string -> integer with `decimals` (e.g. gwei/ETH -> wei). */
export function decimalToUnits(value: string, decimals: number): bigint {
  const [whole, frac = ""] = value.split(".") as [string, string?];
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.slice(0, decimals).padEnd(decimals, "0") || "0");
}

export function buildNoiseConfig(env: NoiseEnv, loadChain = loadDeployment): NoiseConfig {
  const account = env.NOISE_TRADER_PRIVATE_KEY ? privateKeyToAccount(env.NOISE_TRADER_PRIVATE_KEY as `0x${string}`) : null;
  const wantedChains = env.NOISE_CHAINS?.split(",").map(Number);
  const wantedStocks = env.NOISE_STOCKS?.split(",");

  const chains: NoiseChain[] = [];
  const watchChains: NoiseChain[] = [];
  for (const def of CHAIN_DEFS) {
    if (def.optional) continue; // Hedera: SaucerSwap, not our router
    const d = loadChain(def.chain.id);
    if (d.venueType !== "uniswap-v4") continue;
    const poolsFor = (tickers: string[]) =>
      tickers.flatMap((ticker): NoisePoolConfig[] => {
        const s = stockDeployment(d, ticker);
        return s && s.venueType === "uniswap-v4" ? [{ ticker, deployment: s, poolKey: poolKeyOf(s) }] : [];
      });
    const { url } = rpcUrlFor(def, env as unknown as Env);
    const base = { chain: def.chain, chainId: def.chain.id, name: d.chainName, rpcUrl: url, quoteSymbol: d.quoteSymbol };

    // every EVM chain is watched for the bot's answer, whatever NOISE_CHAINS / NOISE_STOCKS say
    const watched = poolsFor(d.tickers);
    if (watched.length > 0) watchChains.push({ ...base, pools: watched });

    if (wantedChains && !wantedChains.includes(def.chain.id)) continue;
    if (account && d.noiseTrader !== account.address) {
      throw new Error(`NOISE_TRADER_PRIVATE_KEY controls ${account.address}, but ${d.chainName} was deployed for noise trader ${d.noiseTrader}`);
    }
    const pools = poolsFor(wantedStocks ?? d.tickers);
    if (pools.length === 0) continue;
    chains.push({ ...base, pools });
  }
  if (wantedChains) {
    const missing = wantedChains.filter((id) => !chains.some((c) => c.chainId === id));
    if (missing.length > 0) throw new Error(`NOISE_CHAINS: no Uniswap v4 deployment with the requested stocks on ${missing.join(", ")}`);
  }
  if (chains.length === 0) throw new Error("noise trader: no chain to trade on");

  return {
    env,
    account,
    chains,
    watchChains,
    until: env.NOISE_UNTIL ? new Date(env.NOISE_UNTIL) : null,
    priceApiBaseUrl: env.PRICE_API_BASE_URL ?? DEFAULT_PRICE_API_BASE_URL["equity-oracle"],
    maxGasPriceWei: decimalToUnits(env.NOISE_MAX_GAS_GWEI, 9),
    minEthWei: decimalToUnits(env.NOISE_MIN_ETH, 18),
  };
}
