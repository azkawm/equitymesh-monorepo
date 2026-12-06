import { ENS_KEYS, permissionedResolverAbi, type AgentStatus, type EnsDeployment } from "@equitymesh/core/ens";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { toHex, type Address, type Hex } from "viem";
import { normalize, packetToBytes } from "viem/ens";
import type { VenuePublicClient, VenueWalletClient } from "../chain/clients";
import { describeRevert } from "../chain/errors";
import { REPO_ROOT } from "../config/paths";

/**
 * The bot publishes its own status in ENS (docs/ENS.md): the `equitymesh.status` text record of
 * bot.<fleet>.eth on Sepolia. Its wallet was given the right to edit that ONE record on its own
 * resolver (ENSv2 Enhanced Access Control); it cannot change its address or any other record.
 *
 * Runs between cycles, at most every ENS_STATUS_INTERVAL_SEC, from the same wallet client the bot
 * trades with on Sepolia, so its transactions never overlap a trade's. Off unless ENS_STATUS=on.
 * Any failure is printed once and never stops a cycle.
 */

export const ENS_DEPLOYMENT_FILE = path.join(REPO_ROOT, "ens", "deployment.json");

export interface EnsStatusTarget {
  chainId: number;
  name: string;
  resolver: Address;
  key: string;
}

/** Where the bot writes, from ens/deployment.json; null when the fleet is not registered or the bot has no delegated record. */
export function loadEnsStatusTarget(bot: Address, file = ENS_DEPLOYMENT_FILE): EnsStatusTarget | null {
  if (!existsSync(file)) return null;
  const d = JSON.parse(readFileSync(file, "utf8")) as EnsDeployment;
  const agent = Object.values(d.agents).find((a) => a.delegate?.toLowerCase() === bot.toLowerCase() && a.delegatedKey);
  return agent ? { chainId: d.chainId, name: agent.name, resolver: agent.resolver, key: agent.delegatedKey! } : null;
}

export interface StatusFacts {
  mode: string;
  chains: number[];
  lastOutcome: string | null;
  lastTrade: AgentStatus["lastTrade"];
  realizedNet24h: string | null;
  trades24h: number | null;
}

export function buildStatus(f: StatusFacts, now: Date): AgentStatus {
  return { at: now.toISOString(), ...f };
}

/** The part that matters for "did anything change": everything but the timestamp. */
export const statusFingerprint = (s: AgentStatus) => JSON.stringify({ ...s, at: "" });

export interface EnsStatusDeps {
  target: EnsStatusTarget;
  publicClient: VenuePublicClient;
  walletClient: VenueWalletClient;
  intervalSec: number;
  /** republish at least this often even when nothing changed, so readers see the bot is alive */
  maxAgeSec?: number;
  log?: (line: string) => void;
  now?: () => number;
}

export class EnsStatusPublisher {
  private lastAttempt = 0;
  private lastPublished = 0;
  private lastFingerprint = "";
  private warned = false;

  constructor(private readonly d: EnsStatusDeps) {}

  /** Call between cycles. Sends at most one transaction, and only when it is due. Returns the tx hash when it sent one. */
  async maybePublish(facts: StatusFacts): Promise<Hex | null> {
    const now = (this.d.now ?? Date.now)();
    const log = this.d.log ?? console.log;
    if (now - this.lastAttempt < this.d.intervalSec * 1000) return null;
    const status = buildStatus(facts, new Date(now));
    const fingerprint = statusFingerprint(status);
    const stale = now - this.lastPublished >= (this.d.maxAgeSec ?? 3600) * 1000;
    if (fingerprint === this.lastFingerprint && !stale) return null;
    this.lastAttempt = now;

    try {
      const { request } = await this.d.publicClient.simulateContract({
        account: this.d.walletClient.account,
        address: this.d.target.resolver,
        abi: permissionedResolverAbi,
        functionName: "setText",
        args: [toHex(packetToBytes(normalize(this.d.target.name))), this.d.target.key, JSON.stringify(status)],
      });
      const hash = await this.d.walletClient.writeContract(request as Parameters<VenueWalletClient["writeContract"]>[0]);
      // wait, so the next cycle's trade on this chain follows it instead of racing it
      const receipt = await this.d.publicClient.waitForTransactionReceipt({ hash, timeout: 60_000 }).catch(() => null);
      if (receipt && receipt.status !== "success") throw new Error(`reverted (${hash})`);
      this.lastPublished = now;
      this.lastFingerprint = fingerprint;
      this.warned = false;
      log(`  ens: published ${this.d.target.key} on ${this.d.target.name} (${hash})`);
      return hash;
    } catch (err) {
      if (!this.warned) log(`  ens: status not published (${describeRevert(err)}); will retry`);
      this.warned = true;
      return null;
    }
  }
}
