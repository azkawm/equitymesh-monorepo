import type { Chain } from "viem";
import { baseSepolia, hederaTestnet, sepolia, unichainSepolia } from "viem/chains";
import type { Env } from "./env";

/**
 * The live venues. EVM chains must match contracts/script/utils/Chains.sol.
 * `opStack`: the chain charges an L1 data fee per transaction (OP-stack L2s); Ethereum Sepolia does not.
 * `swapGas`: per-swap gas the risk engine assumes before execution, incl. the EquityMeshHook. Measured
 *   router swaps (SmokeTest, 2026-12-03): ~152k on Base / Unichain Sepolia (first live trade 2026-11-30:
 *   ~135k), ~272k on Ethereum Sepolia, where the Amsterdam fork prices state changes higher. ~10-20%
 *   headroom on top. (The fork tests keep their own 220k: cold storage on a fresh fork costs more.)
 * `optional`: the venue is used only when its deployment file exists (Hedera: hedera/ deploy script).
 *   Hedera charges at least 80% of the gas limit, so its estimate errs high (SaucerSwap V2 swap via
 *   the router: re-measure after the first smoke swap).
 */
export const CHAIN_DEFS = [
  {
    chain: baseSepolia,
    rpcEnv: "BASE_SEPOLIA_RPC_URL",
    rpcDefault: "https://base-sepolia-rpc.publicnode.com",
    opStack: true,
    swapGas: 160_000n,
    optional: false,
  },
  {
    chain: unichainSepolia,
    rpcEnv: "UNICHAIN_SEPOLIA_RPC_URL",
    rpcDefault: "https://sepolia.unichain.org",
    opStack: true,
    swapGas: 160_000n,
    optional: false,
  },
  {
    chain: sepolia,
    rpcEnv: "SEPOLIA_RPC_URL",
    rpcDefault: "https://ethereum-sepolia-rpc.publicnode.com",
    opStack: false,
    swapGas: 300_000n,
    optional: false,
  },
  {
    chain: hederaTestnet,
    rpcEnv: "HEDERA_TESTNET_RPC_URL",
    rpcDefault: "https://testnet.hashio.io/api",
    opStack: false,
    swapGas: 400_000n,
    optional: true,
  },
] as const satisfies readonly { chain: Chain; rpcEnv: keyof Env; rpcDefault: string; opStack: boolean; swapGas: bigint; optional: boolean }[];

export type ChainDef = (typeof CHAIN_DEFS)[number];

export function rpcUrlFor(def: ChainDef, env: Env): { url: string; isPublicFallback: boolean } {
  const configured = env[def.rpcEnv];
  return configured ? { url: configured, isPublicFallback: false } : { url: def.rpcDefault, isPublicFallback: true };
}
