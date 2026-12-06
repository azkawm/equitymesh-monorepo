import { DEFAULT_FLEET_NAME, ENS_KEYS, ENSV2_SEPOLIA, type AgentStatus } from "@equitymesh/core/ens";
import { createPublicClient, http, type Address } from "viem";
import { sepolia } from "viem/chains";
import { normalize } from "viem/ens";

/**
 * The agent fleet, read from ENS (ENSv2 on Sepolia) at request time: which agents exist, their
 * wallets, what they do, where to reach them, and the status the bot publishes about itself.
 * Nothing here is configured in the app except the fleet's NAME: the list of agents is the
 * `equitymesh.agents` text record of that name, and every other field is a record of a sub-name.
 * Cached for a minute so a page load does not cost fifty RPC calls.
 */

export interface EnsAgent {
  label: string;
  name: string;
  /** address record (the wallet others can verify and pay); null when the agent has no wallet */
  address: Address | null;
  role: string | null;
  description: string | null;
  url: string | null;
  context: string | null;
  endpoints: { web: string | null; mcp: string | null; a2a: string | null };
  chains: number[];
  hederaAccount: string | null;
  /** parsed `equitymesh.status`, written by the agent's own wallet; null when absent or not JSON */
  status: AgentStatus | null;
  explorerUrl: string;
}

export interface EnsFleet {
  name: string;
  chain: "sepolia";
  address: Address | null;
  description: string | null;
  url: string | null;
  context: string | null;
  agents: EnsAgent[];
  /** lower-case wallet address -> ENS name, for labelling on-chain activity */
  names: Record<string, string>;
  readAt: string;
  explorerUrl: string;
}

const TTL_MS = 60_000;
let cached: { at: number; fleet: EnsFleet } | null = null;
let inFlight: Promise<EnsFleet> | null = null;

export const fleetName = () => process.env.ENS_FLEET_NAME?.trim() || DEFAULT_FLEET_NAME;

function client() {
  const url = process.env.ENS_RPC_URL?.trim() || "https://ethereum-sepolia-rpc.publicnode.com";
  return createPublicClient({ chain: sepolia, transport: http(url, { timeout: 12_000, retryCount: 1 }) });
}

/** `equitymesh.status` -> AgentStatus, or null when it is missing or not the expected JSON. */
export function parseStatus(raw: string | null): AgentStatus | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw) as Partial<AgentStatus>;
    if (typeof j.at !== "string" || Number.isNaN(Date.parse(j.at)) || typeof j.mode !== "string" || !Array.isArray(j.chains)) return null;
    return {
      at: j.at,
      mode: j.mode,
      chains: j.chains.filter((c): c is number => Number.isInteger(c)),
      lastOutcome: typeof j.lastOutcome === "string" ? j.lastOutcome : null,
      lastTrade: j.lastTrade && typeof j.lastTrade === "object" && typeof j.lastTrade.ticker === "string" ? j.lastTrade : null,
      realizedNet24h: typeof j.realizedNet24h === "string" ? j.realizedNet24h : null,
      trades24h: typeof j.trades24h === "number" ? j.trades24h : null,
    };
  } catch {
    return null;
  }
}

/** "bot, noise ,feed" -> ["bot", "noise", "feed"]: valid single labels only, no duplicates. */
export function parseAgentLabels(raw: string | null): string[] {
  const out: string[] = [];
  for (const part of (raw ?? "").split(",")) {
    const label = part.trim().toLowerCase();
    if (/^[a-z0-9-]{1,40}$/.test(label) && !out.includes(label)) out.push(label);
  }
  return out;
}

const explorer = (name: string) => `${ENSV2_SEPOLIA.explorer}/name/${name}`;

async function read(): Promise<EnsFleet> {
  const c = client();
  const fleet = normalize(fleetName());
  const text = (name: string, key: string) => c.getEnsText({ name, key }).catch(() => null);
  const addr = (name: string) => c.getEnsAddress({ name }).catch(() => null);

  // the fleet lists its own agents: without that record there is nothing to show
  const agentsRaw = await c.getEnsText({ name: fleet, key: ENS_KEYS.agents });
  const [address, description, url, context] = await Promise.all([addr(fleet), text(fleet, ENS_KEYS.description), text(fleet, ENS_KEYS.url), text(fleet, ENS_KEYS.context)]);

  const agents = await Promise.all(
    parseAgentLabels(agentsRaw).map(async (label): Promise<EnsAgent> => {
      const name = normalize(`${label}.${fleet}`);
      const [a, role, desc, u, ctx, web, mcp, a2a, chains, hederaAccount, status] = await Promise.all([
        addr(name),
        text(name, ENS_KEYS.role),
        text(name, ENS_KEYS.description),
        text(name, ENS_KEYS.url),
        text(name, ENS_KEYS.context),
        text(name, ENS_KEYS.endpointWeb),
        text(name, ENS_KEYS.endpointMcp),
        text(name, ENS_KEYS.endpointA2a),
        text(name, ENS_KEYS.chains),
        text(name, ENS_KEYS.hederaAccount),
        text(name, ENS_KEYS.status),
      ]);
      return {
        label,
        name,
        address: a,
        role,
        description: desc,
        url: u,
        context: ctx,
        endpoints: { web, mcp, a2a },
        chains: (chains ?? "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0),
        hederaAccount,
        status: parseStatus(status),
        explorerUrl: explorer(name),
      };
    }),
  );

  // first agent listed wins when two share a wallet (the feed and the fleet owner do)
  const names: Record<string, string> = {};
  for (const a of agents) if (a.address && !names[a.address.toLowerCase()]) names[a.address.toLowerCase()] = a.name;

  return { name: fleet, chain: "sepolia", address, description, url, context, agents, names, readAt: new Date().toISOString(), explorerUrl: explorer(fleet) };
}

/** The fleet from ENS, at most a minute old. Concurrent callers share one read. */
export async function readFleet(now = Date.now()): Promise<EnsFleet> {
  if (cached && now - cached.at < TTL_MS) return cached.fleet;
  inFlight ??= read()
    .then((fleet) => {
      cached = { at: Date.now(), fleet };
      return fleet;
    })
    .finally(() => {
      inFlight = null;
    });
  return inFlight;
}

/** Tests only. */
export function resetEnsCacheForTests(): void {
  cached = null;
  inFlight = null;
}
