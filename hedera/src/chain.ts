import { AccountId, Client, PrivateKey } from "@hashgraph/sdk";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import {
  createPublicClient,
  createWalletClient,
  decodeAbiParameters,
  getAddress,
  http,
  parseAbi,
  type Abi,
  type Address,
  type Hex,
  type PrivateKeyAccount,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import { CONTRACTS_DIR, type HederaEnv } from "./env";
import type { ExchangeRate } from "./plan";

// ---------------------------------------------------------------------------------------------
// SaucerSwap V2 testnet (docs.saucerswap.finance/developers/contracts, checked 2026-12-04)
// ---------------------------------------------------------------------------------------------

export const SAUCER = {
  factory: { id: "0.0.1197038", address: "0x00000000000000000000000000000000001243ee" },
  swapRouter: { id: "0.0.1414040", address: "0x0000000000000000000000000000000000159398" },
  quoterV2: { id: "0.0.1390002", address: "0x00000000000000000000000000000000001535b2" },
  positionManager: { id: "0.0.1308184", address: "0x000000000000000000000000000000000013f618" },
  /** LP position NFT (HTS); the mint recipient must be associated with it */
  lpNft: { id: "0.0.1310436" },
} as const;

export const factoryAbi = parseAbi([
  "function getPool(address tokenA, address tokenB, uint24 fee) view returns (address)",
  "function poolCreateFee() view returns (uint256)",
  "function mintFee() view returns (uint256)",
]);

export const positionManagerAbi = parseAbi([
  "struct MintParams { address token0; address token1; uint24 fee; int24 tickLower; int24 tickUpper; uint256 amount0Desired; uint256 amount1Desired; uint256 amount0Min; uint256 amount1Min; address recipient; uint256 deadline; }",
  "function createAndInitializePoolIfNecessary(address token0, address token1, uint24 fee, uint160 sqrtPriceX96) payable returns (address pool)",
  "function mint(MintParams params) payable returns (uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)",
  "function refundETH() payable",
  "function multicall(bytes[] data) payable returns (bytes[] results)",
]);

export const poolAbi = parseAbi(["function liquidity() view returns (uint128)"]);

export const quoterAbi = parseAbi([
  "function quoteExactInput(bytes path, uint256 amountIn) returns (uint256 amountOut, uint160[] sqrtPriceX96AfterList, uint32[] initializedTicksCrossedList, uint256 gasEstimate)",
]);

export const routerAbi = parseAbi([
  "struct ExactInputParams { bytes path; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; }",
  "function exactInput(ExactInputParams params) payable returns (uint256 amountOut)",
]);

export const oracleAbi = parseAbi([
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

export const erc20Abi = parseAbi([
  "function balanceOf(address) view returns (uint256)",
  "function allowance(address owner, address spender) view returns (uint256)",
]);

// ---------------------------------------------------------------------------------------------
// clients
// ---------------------------------------------------------------------------------------------

export interface Wallet {
  name: "deployer" | "bot" | "noise";
  account: PrivateKeyAccount;
  sdkKey: PrivateKey;
}

export function wallets(env: HederaEnv): Record<Wallet["name"], Wallet> {
  const w = (name: Wallet["name"], hex: string): Wallet => ({
    name,
    account: privateKeyToAccount(hex as Hex),
    sdkKey: PrivateKey.fromStringECDSA(hex.slice(2)),
  });
  return {
    deployer: w("deployer", env.DEPLOYER_PRIVATE_KEY),
    bot: w("bot", env.BOT_PRIVATE_KEY),
    noise: w("noise", env.NOISE_TRADER_PRIVATE_KEY),
  };
}

export const publicClientFor = (env: HederaEnv) =>
  createPublicClient({ chain: hederaTestnet, transport: http(env.HEDERA_TESTNET_RPC_URL, { retryCount: 3, timeout: 60_000 }) });
export type HederaPublicClient = ReturnType<typeof publicClientFor>;

export const walletClientFor = (env: HederaEnv, account: PrivateKeyAccount) =>
  createWalletClient({ account, chain: hederaTestnet, transport: http(env.HEDERA_TESTNET_RPC_URL, { retryCount: 1, timeout: 120_000 }) });

/** SDK client paying with (and signing as) one wallet. Close it when done. */
export function sdkClient(accountId: string, w: Wallet): Client {
  return Client.forTestnet().setOperator(AccountId.fromString(accountId), w.sdkKey);
}

/** 0.0.N -> long-zero EVM address */
export const longZero = (id: string): Address => getAddress(`0x${AccountId.fromString(id).toSolidityAddress()}`);

/** slot0 decoded by hand: (sqrtPriceX96, tick) */
export async function readSlot0(c: HederaPublicClient, pool: Address): Promise<{ sqrtPriceX96: bigint; tick: number }> {
  const { data } = await c.call({ to: pool, data: "0x3850c7bd" });
  if (!data || data.length < 130) throw new Error("slot0: empty response");
  const [sqrtPriceX96, tick] = decodeAbiParameters([{ type: "uint160" }, { type: "int24" }], data.slice(0, 130) as Hex);
  return { sqrtPriceX96, tick };
}

// ---------------------------------------------------------------------------------------------
// mirror node
// ---------------------------------------------------------------------------------------------

export interface MirrorAccount {
  account: string;
  evm_address: string | null;
  balance: { balance: number };
  key: { _type: string; key: string } | null;
  max_automatic_token_associations: number;
}

export class Mirror {
  constructor(private base: string) {}

  private async get<T>(p: string): Promise<T | null> {
    const res = await fetch(`${this.base}/api/v1${p}`, { headers: { accept: "application/json" } });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`mirror node ${p}: HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  /** account by EVM address (alias) or 0.0.N; null when it does not exist */
  account(idOrEvm: string): Promise<MirrorAccount | null> {
    return this.get<MirrorAccount>(`/accounts/${idOrEvm}`);
  }

  async exchangeRate(): Promise<ExchangeRate> {
    const r = await this.get<{ current_rate: ExchangeRate }>("/network/exchangerate");
    if (!r) throw new Error("mirror node: no exchange rate");
    return r.current_rate;
  }

  async isAssociated(accountId: string, tokenId: string): Promise<boolean> {
    const r = await this.get<{ tokens: unknown[] }>(`/accounts/${accountId}/tokens?token.id=${tokenId}`);
    return (r?.tokens.length ?? 0) > 0;
  }

  /** contract id (0.0.N) for an EVM contract address */
  async contractId(address: Address): Promise<string | null> {
    const r = await this.get<{ contract_id: string }>(`/contracts/${address}`);
    return r?.contract_id ?? null;
  }
}

// ---------------------------------------------------------------------------------------------
// forge artifacts (run `forge build` in contracts/ first)
// ---------------------------------------------------------------------------------------------

export function artifact(name: "MockOracle" | "StockUIMultiplier"): { abi: Abi; bytecode: Hex } {
  const file = path.join(CONTRACTS_DIR, "out", `${name}.sol`, `${name}.json`);
  if (!existsSync(file)) throw new Error(`missing ${file}: run \`forge build\` in contracts/`);
  const a = JSON.parse(readFileSync(file, "utf8")) as { abi: Abi; bytecode: { object: Hex } };
  return { abi: a.abi, bytecode: a.bytecode.object };
}
