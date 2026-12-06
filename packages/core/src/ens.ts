import type { Address, Hex } from "viem";

/**
 * ENS identity for the EquityMesh agents (docs/ENS.md). The fleet is a subtree of one name on
 * Sepolia (ENSv2): every agent is a sub-name with its wallet, what it does and where to reach it.
 * Nothing about the agents is hard-coded in the apps: they read the fleet list and every record
 * from ENS. This file only holds the record KEYS and the ENSv2 contract addresses.
 */

/** The fleet's name. Apps may override it with ENS_FLEET_NAME. */
export const DEFAULT_FLEET_NAME = "equitymesh.eth";

/** Text records. `agent-*` are ENSIP-26, `class` is ENSIP-27; `equitymesh.*` are ours. */
export const ENS_KEYS = {
  /** on the fleet name: comma-separated sub-name labels, e.g. "bot,assistant,noise,feed" */
  agents: "equitymesh.agents",
  description: "description",
  url: "url",
  class: "class",
  context: "agent-context",
  endpointWeb: "agent-endpoint[web]",
  endpointMcp: "agent-endpoint[mcp]",
  endpointA2a: "agent-endpoint[a2a]",
  role: "equitymesh.role",
  chains: "equitymesh.chains",
  /** written by the agent ITSELF (delegated with Enhanced Access Control): JSON, see AgentStatus */
  status: "equitymesh.status",
  /** Hedera account id of the agent's wallet, when it has one */
  hederaAccount: "equitymesh.hedera-account",
} as const;

/** What an agent publishes about itself in `equitymesh.status`. */
export interface AgentStatus {
  at: string;
  mode: string;
  /** chains it is trading right now */
  chains: number[];
  lastOutcome: string | null;
  lastTrade: { at: string; ticker: string; buyChainId: number; sellChainId: number; net: string | null } | null;
  /** realized net of live trades, last 24 h (whole quote tokens, decimal string) */
  realizedNet24h: string | null;
  trades24h: number | null;
}

/** ENSv2 on Sepolia (docs.ens.domains/learn/deployments, contracts-v2 5026725). */
export const ENSV2_SEPOLIA = {
  chainId: 11155111,
  ethRegistrar: "0xf633e7fc17e2bbe0d0965d18ec1821dcb754a3d3",
  verifiableFactory: "0xda70306c98e97ece36f997a21368e53298572991",
  permissionedResolverImpl: "0x115eb53f0c60696633855f90b138178fb40b2b2c",
  userRegistryImpl: "0x0822d199699f0a9d378617817a1439663234a126",
  mockUsdc: "0x240b0316df57887dbbe58b586508b19e633a14aa",
  explorer: "https://sepolia.explorer.ens.domains",
  app: "https://sepolia.app.ens.domains",
} as const satisfies Record<string, Address | number | string>;

/** Written by ens/setup.ts (ens/deployment.json): what was registered and where the records live. */
export interface EnsDeployment {
  chainId: number;
  name: string;
  owner: Address;
  /** our sub-registry: the agents are owned sub-names in it */
  registry: Address;
  /** resolver of the fleet name and of the agents without a resolver of their own */
  resolver: Address;
  agents: Record<string, { name: string; resolver: Address; wallet: Address | null; delegate: Address | null; delegatedKey: string | null }>;
  registeredAt: string;
  txs: Record<string, Hex>;
}

/** Minimal resolver ABI: what the bot needs to write its own status record. */
export const permissionedResolverAbi = [
  { type: "function", name: "setText", stateMutability: "nonpayable", inputs: [{ name: "name", type: "bytes" }, { name: "key", type: "string" }, { name: "value", type: "string" }], outputs: [] },
] as const;
