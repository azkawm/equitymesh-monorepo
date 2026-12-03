import { createPublicClient, createWalletClient, http, type Chain, type PrivateKeyAccount } from "viem";
import { publicActionsL2 } from "viem/op-stack";
import type { ChainConfig, MarketConfig, VenueConfig } from "../config";

type RpcTarget = { chain: Chain; rpcUrl: string };

/** Public client with OP-stack actions (estimateL1Fee) for one chain. */
export function makePublicClient(v: RpcTarget) {
  return createPublicClient({
    chain: v.chain,
    transport: http(v.rpcUrl, { retryCount: 2, timeout: 15_000 }),
    batch: { multicall: false },
  }).extend(publicActionsL2());
}

/** Wallet client for the bot on one chain. Used by the executor. */
export function makeWalletClient(v: RpcTarget, account: PrivateKeyAccount) {
  return createWalletClient({
    account,
    chain: v.chain,
    transport: http(v.rpcUrl, { retryCount: 2, timeout: 15_000 }),
  });
}

export type VenuePublicClient = ReturnType<typeof makePublicClient>;
export type VenueWalletClient = ReturnType<typeof makeWalletClient>;

/** One stock's pool on one chain, with that chain's (shared) RPC clients. */
export interface VenueClients {
  venue: VenueConfig;
  publicClient: VenuePublicClient;
  walletClient: VenueWalletClient;
}

/** A market (one stock) with its venues' clients. */
export interface MarketClients {
  ticker: string;
  stockSymbol: string;
  clients: VenueClients[];
  config: MarketConfig;
}

/**
 * One public + wallet client per CHAIN, shared by every stock's venue on that chain, so all markets
 * use the same RPC connection (and the same nonce source) per chain.
 */
export function makeMarketClients(chains: ChainConfig[], markets: MarketConfig[], account: PrivateKeyAccount): MarketClients[] {
  const perChain = new Map(
    chains.map((c) => [c.chainId, { publicClient: makePublicClient(c), walletClient: makeWalletClient(c, account) }] as const),
  );
  return markets.map((m) => ({
    ticker: m.ticker,
    stockSymbol: m.stockSymbol,
    config: m,
    clients: m.venues.map((venue) => {
      const c = perChain.get(venue.chainId);
      if (!c) throw new Error(`no clients for chain ${venue.chainId}`);
      return { venue, ...c };
    }),
  }));
}
