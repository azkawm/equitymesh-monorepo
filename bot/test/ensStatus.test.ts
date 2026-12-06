import { describe, expect, it } from "vitest";
import type { VenuePublicClient, VenueWalletClient } from "../src/chain/clients";
import { buildStatus, EnsStatusPublisher, loadEnsStatusTarget, statusFingerprint, type StatusFacts } from "../src/ens/status";

const BOT = "0xd94C52bC2aBf91984b37A00C00cB77646edc47E0";
const facts = (over: Partial<StatusFacts> = {}): StatusFacts => ({ mode: "LIVE", chains: [84532, 1301, 11155111], lastOutcome: "NO_ACTION", lastTrade: null, realizedNet24h: "12.34", trades24h: 3, ...over });

function harness(opts: { fail?: boolean } = {}) {
  let clock = 1_000_000_000_000;
  const sent: { address: string; functionName: string; args: readonly unknown[] }[] = [];
  const logs: string[] = [];
  const publicClient = {
    simulateContract: async (req: { address: string; functionName: string; args: readonly unknown[] }) => {
      if (opts.fail) throw new Error("execution reverted");
      return { request: req };
    },
    waitForTransactionReceipt: async () => ({ status: "success" }),
  } as unknown as VenuePublicClient;
  const walletClient = {
    account: { address: BOT },
    writeContract: async (req: { address: string; functionName: string; args: readonly unknown[] }) => {
      sent.push(req);
      return `0x${String(sent.length).padStart(64, "0")}`;
    },
  } as unknown as VenueWalletClient;
  const publisher = new EnsStatusPublisher({
    target: { chainId: 11155111, name: "bot.equitymesh.eth", resolver: "0xf10642054e7345286941ed34764B0e7dc2c8b022", key: "equitymesh.status" },
    publicClient,
    walletClient,
    intervalSec: 600,
    maxAgeSec: 3600,
    log: (l) => logs.push(l),
    now: () => clock,
  });
  return { publisher, sent, logs, advance: (sec: number) => void (clock += sec * 1000) };
}

describe("ENS status the bot publishes about itself", () => {
  it("finds its delegated record in ens/deployment.json", () => {
    expect(loadEnsStatusTarget(BOT)).toEqual({ chainId: 11155111, name: "bot.equitymesh.eth", resolver: "0xf10642054e7345286941ed34764B0e7dc2c8b022", key: "equitymesh.status" });
    expect(loadEnsStatusTarget("0x0000000000000000000000000000000000000001")).toBeNull(); // no record delegated to this wallet
    expect(loadEnsStatusTarget(BOT, "/no/such/file.json")).toBeNull();
  });

  it("writes one text record: its own name, the delegated key, JSON status", async () => {
    const h = harness();
    expect(await h.publisher.maybePublish(facts())).toMatch(/^0x0+1$/);
    expect(h.sent).toHaveLength(1);
    const [name, key, value] = h.sent[0]!.args as [string, string, string];
    expect(h.sent[0]).toMatchObject({ address: "0xf10642054e7345286941ed34764B0e7dc2c8b022", functionName: "setText" });
    expect(name).toBe("0x03626f740a6571756974796d6573680365746800"); // DNS-encoded bot.equitymesh.eth
    expect(key).toBe("equitymesh.status");
    expect(JSON.parse(value)).toMatchObject({ mode: "LIVE", chains: [84532, 1301, 11155111], realizedNet24h: "12.34", trades24h: 3, lastTrade: null });
  });

  it("sends at most one transaction per interval, and none while nothing changed", async () => {
    const h = harness();
    await h.publisher.maybePublish(facts());
    h.advance(15);
    expect(await h.publisher.maybePublish(facts({ trades24h: 4 }))).toBeNull(); // changed, but inside the interval
    h.advance(600);
    expect(await h.publisher.maybePublish(facts())).toBeNull(); // due, but identical to what is published
    expect(await h.publisher.maybePublish(facts({ trades24h: 4 }))).not.toBeNull();
    expect(h.sent).toHaveLength(2);
    h.advance(3600);
    expect(await h.publisher.maybePublish(facts({ trades24h: 4 }))).not.toBeNull(); // unchanged for an hour: refresh, so readers see it is alive
  });

  it("a refused or failed write never throws; it is logged once and retried later", async () => {
    const h = harness({ fail: true });
    expect(await h.publisher.maybePublish(facts())).toBeNull();
    h.advance(600);
    expect(await h.publisher.maybePublish(facts())).toBeNull();
    expect(h.sent).toHaveLength(0);
    expect(h.logs.filter((l) => l.includes("not published"))).toHaveLength(1);
  });

  it("the fingerprint ignores the timestamp", () => {
    const a = buildStatus(facts(), new Date(0));
    const b = buildStatus(facts(), new Date(60_000));
    expect(statusFingerprint(a)).toBe(statusFingerprint(b));
    expect(statusFingerprint(a)).not.toBe(statusFingerprint(buildStatus(facts({ mode: "DRY_RUN" }), new Date(0))));
  });
});
