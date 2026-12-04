import { parse as parseDotenv } from "dotenv";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const HEDERA_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const REPO_ROOT = path.resolve(HEDERA_ROOT, "..");
export const CONTRACTS_DIR = path.join(REPO_ROOT, "contracts");

const key = z.string().regex(/^0x[0-9a-fA-F]{64}$/, "must be 0x followed by 64 hex characters");
const hbar = z.coerce.number().positive();

/**
 * Keys this script reads. Private keys come from contracts/.env (the same wallets as the EVM
 * deploy); they are used to sign and are never printed.
 */
const envSchema = z.object({
  DEPLOYER_PRIVATE_KEY: key,
  BOT_PRIVATE_KEY: key,
  NOISE_TRADER_PRIVATE_KEY: key,
  HEDERA_TESTNET_RPC_URL: z.url().default("https://testnet.hashio.io/api"),
  HEDERA_MIRROR_URL: z.url().default("https://testnet.mirrornode.hedera.com"),
  /** reference chain for the default start price (its NVDA MockOracle) */
  BASE_SEPOLIA_RPC_URL: z.url().default("https://sepolia.base.org"),
  /** HBAR each wallet should hold for gas (topped up from the deployer) */
  HEDERA_BOT_HBAR: hbar.default(40),
  HEDERA_NOISE_HBAR: hbar.default(20),
});
export type HederaEnv = z.infer<typeof envSchema>;
const KEYS = Object.keys(envSchema.shape) as (keyof HederaEnv)[];

/** Precedence: shell environment > hedera/.env > contracts/.env. Other keys in those files are ignored. */
export function loadEnv(raw: Record<string, string | undefined> = process.env): HederaEnv {
  const files = [path.join(HEDERA_ROOT, ".env"), path.join(CONTRACTS_DIR, ".env")].filter((f) => existsSync(f));
  const merged: Record<string, string> = {};
  for (const file of [...files].reverse()) {
    const parsed = parseDotenv(readFileSync(file));
    for (const k of KEYS) if (parsed[k]) merged[k] = parsed[k]!;
  }
  for (const k of KEYS) if (raw[k]) merged[k] = raw[k]!;
  const r = envSchema.safeParse(merged);
  if (!r.success) {
    // never echo values: they include private keys
    throw new Error(`Invalid configuration:\n${r.error.issues.map((i) => `  - ${i.path.join(".")}: ${i.message}`).join("\n")}`);
  }
  return r.data;
}
