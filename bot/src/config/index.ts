import { existsSync } from "node:fs";
import path from "node:path";
import type { Chain, PrivateKeyAccount } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { assetsOf, type Assets } from "./assets";
import { CHAIN_DEFS, rpcUrlFor } from "./chains";
import {
  DEPLOYMENTS_DIR,
  loadDeployment,
  poolKeyOf,
  stockDeployment,
  type ChainDeployment,
  type PoolKey,
  type SaucerDeployment,
  type V4Deployment,
} from "./deployments";
import { loadEnv, type Env } from "./env";
import { policyFromEnv, type Policy } from "./policy";
import { apiPriceSource, DEFAULT_PRICE_API_BASE_URL, priceUrlPattern, type PriceApiOptions, type PriceSource } from "../price/priceApi";

/** One chain: RPC + gas settings and its deployment file (shared contracts + every stock pool). */
export interface ChainConfig {
  chain: Chain;
  chainId: number;
  name: string;
  rpcUrl: string;
  rpcIsPublicFallback: boolean;
  /** Charges an OP-stack L1 data fee (false for Ethereum Sepolia). */
  opStack: boolean;
  /** Per-swap gas units assumed before execution (see CHAIN_DEFS). */
  swapGas: bigint;
  deployment: ChainDeployment;
}

/**
 * One stock's pool on one chain: what the monitor, risk engine and executor work with.
 * `uniswap-v4`: our hook + router (EVM testnets). `saucerswap-v2`: SaucerSwap V2 on Hedera.
 */
export type VenueConfig =
  | (Omit<ChainConfig, "deployment"> & { venueType: "uniswap-v4"; deployment: V4Deployment; poolKey: PoolKey })
  | (Omit<ChainConfig, "deployment"> & { venueType: "saucerswap-v2"; deployment: SaucerDeployment });

export type V4VenueConfig = Extract<VenueConfig, { venueType: "uniswap-v4" }>;
export type SaucerVenueConfig = Extract<VenueConfig, { venueType: "saucerswap-v2" }>;

/** One stock traded across every chain it is deployed on (at least two). */
export interface MarketConfig {
  ticker: string;
  stockSymbol: string;
  venues: VenueConfig[];
  /** Reference price from the price API; null when PRICE_SOURCE=onchain (MockOracle). */
  priceSource: PriceSource | null;
}

export interface Config {
  env: Env;
  policy: Policy;
  chains: ChainConfig[];
  markets: MarketConfig[];
  /** Quote token + traded stocks (symbols, decimals), checked across venues at load. */
  assets: Assets;
  /** Signing account for the bot. Never log or serialise this object. */
  botAccount: PrivateKeyAccount;
  envFiles: string[];
  /** Non-fatal config notes for the startup banner (e.g. a stock deployed on one chain only). */
  warnings: string[];
}

export function loadConfig(): Config {
  const { env, files } = loadEnv();
  const botAccount = privateKeyToAccount(env.BOT_PRIVATE_KEY as `0x${string}`);

  // optional venues (Hedera) take part only once their deployment file exists
  const defs = CHAIN_DEFS.filter((def) => !def.optional || existsSync(path.join(DEPLOYMENTS_DIR, `${def.chain.id}.json`)));
  const chains = defs.map((def): ChainConfig => {
    const deployment = loadDeployment(def.chain.id);
    if (deployment.bot !== botAccount.address) {
      throw new Error(
        `BOT_PRIVATE_KEY controls ${botAccount.address}, but ${deployment.chainName} was deployed for bot ${deployment.bot}`,
      );
    }
    const { url, isPublicFallback } = rpcUrlFor(def, env);
    return {
      chain: def.chain,
      chainId: def.chain.id,
      name: deployment.chainName,
      rpcUrl: url,
      rpcIsPublicFallback: isPublicFallback,
      opStack: def.opStack,
      swapGas: def.swapGas,
      deployment,
    };
  });

  if (!chains.some((c) => c.chainId === env.REFERENCE_CHAIN_ID)) {
    throw new Error(`REFERENCE_CHAIN_ID ${env.REFERENCE_CHAIN_ID} is not one of the configured venues`);
  }

  const { markets, warnings } = buildMarkets(chains, env.STOCKS?.split(","));
  const assets = assetsOf(
    chains.map((c) => ({ ...c.deployment, chainName: c.name })),
    markets.map((m) => m.ticker),
  );
  for (const m of markets) {
    m.priceSource =
      env.PRICE_SOURCE === "api" ? apiPriceSource({ ...priceApiOptions(env), ticker: m.ticker }) : null;
  }
  return { env, policy: policyFromEnv(env), chains, markets, assets, botAccount, envFiles: files, warnings };
}

/**
 * One market per ticker (env STOCKS, else every ticker in the deployment files, in first-seen order).
 * A stock needs pools on at least two chains to be arbitraged: a requested one that has fewer is an
 * error, an unrequested one is skipped with a warning.
 */
/** Price API settings from the environment (base URL defaulted per format). */
export function priceApiOptions(env: Env): Omit<PriceApiOptions, "ticker"> {
  const format = env.PRICE_API_FORMAT;
  return {
    format,
    baseUrl: env.PRICE_API_BASE_URL ?? DEFAULT_PRICE_API_BASE_URL[format],
    exchange: env.PRICE_API_EXCHANGE,
    quoteAsset: env.PRICE_API_QUOTE,
  };
}

/** One line for banners: where the reference price comes from. */
export function describePriceSource(env: Env): string {
  if (env.PRICE_SOURCE !== "api") return "on-chain MockOracle";
  const o = priceApiOptions(env);
  return `price API (${o.format}) ${priceUrlPattern(o)}`;
}

export function buildMarkets(chains: ChainConfig[], requested?: string[]): { markets: MarketConfig[]; warnings: string[] } {
  const warnings: string[] = [];
  const all: string[] = [];
  for (const c of chains) for (const t of c.deployment.tickers) if (!all.includes(t)) all.push(t);
  const tickers = requested ?? all;
  if (tickers.length === 0) throw new Error("no stocks deployed; run script/DeployEquityMesh.s.sol");

  const markets: MarketConfig[] = [];
  for (const ticker of tickers) {
    const venues = chains.flatMap((c): VenueConfig[] => {
      const deployment = stockDeployment(c.deployment, ticker);
      if (!deployment) return [];
      const { deployment: _chainDeployment, ...rest } = c;
      return deployment.venueType === "saucerswap-v2"
        ? [{ ...rest, venueType: "saucerswap-v2", deployment }]
        : [{ ...rest, venueType: "uniswap-v4", deployment, poolKey: poolKeyOf(deployment) }];
    });
    if (venues.length < 2) {
      const where = venues.map((v) => v.name).join(", ") || "no chain";
      if (requested) throw new Error(`STOCKS includes ${ticker}, but it is deployed on ${where}; it needs at least two chains`);
      warnings.push(`${ticker} is deployed on ${where} only; not traded (needs at least two chains)`);
      continue;
    }
    markets.push({ ticker, stockSymbol: venues[0]!.deployment.stockSymbol, venues, priceSource: null });
  }
  if (markets.length === 0) throw new Error("no stock is deployed on at least two chains");
  return { markets, warnings };
}

/** Safe-to-print view of the config (no keys, RPC URLs reduced to their host). */
export function describeConfig(c: Config) {
  return {
    bot: c.botAccount.address,
    mode: c.env.DRY_RUN ? "DRY_RUN" : "LIVE",
    envFiles: c.envFiles,
    stocks: c.markets.map((m) => `${m.ticker} (${m.venues.length} chains)`),
    venues: c.chains.map((v) => ({
      chainId: v.chainId,
      name: v.name,
      rpcHost: new URL(v.rpcUrl).host + (v.rpcIsPublicFallback ? " (public fallback)" : ""),
      venueType: v.deployment.venueType,
      router: v.deployment.venueType === "saucerswap-v2" ? v.deployment.saucerswap.swapRouter : v.deployment.router,
      hook: v.deployment.venueType === "saucerswap-v2" ? null : v.deployment.hook,
      stocks: v.deployment.tickers,
    })),
  };
}
