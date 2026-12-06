import type { EffectiveControl } from "@equitymesh/db";
import { describe, expect, it } from "vitest";
import type { MarketClients } from "../src/chain/clients";
import { parseEnv } from "../src/config/env";
import { policyFromEnv } from "../src/config/policy";
import { activeMarkets, minGapFor, policyFor } from "../src/cycle";
import { parseControlArgs } from "../src/cli/control";
import { QUOTE } from "./fixtures";

const policy = policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: "0x" + "11".repeat(32) })); // min net profit $1
const control = (over: Partial<EffectiveControl>): EffectiveControl => ({ activeChainIds: [84532, 1301, 11155111], skippedChains: [], minNetProfit: {}, ignored: [], ...over });
const market = (ticker: string, chainIds: number[]) => ({ ticker, clients: chainIds.map((chainId) => ({ venue: { chainId } })) }) as unknown as MarketClients;

describe("bot: control", () => {
  it("without control the bot's own policy and every venue apply", () => {
    const markets = [market("NVDA", [84532, 1301, 11155111])];
    expect(activeMarkets(markets, null)).toBe(markets);
    expect(activeMarkets(markets, control({}))).toBe(markets);
    expect(policyFor(policy, "NVDA", null)).toBe(policy);
  });

  it("leaves paused / unfocused chains out of every market: not read, not traded", () => {
    const out = activeMarkets([market("NVDA", [84532, 1301, 11155111]), market("ZM", [84532, 1301])], control({ activeChainIds: [84532, 11155111], skippedChains: [{ chainId: 1301, why: "paused" }] }));
    expect(out.map((m) => [m.ticker, m.clients.map((c) => c.venue.chainId)])).toEqual([
      ["NVDA", [84532, 11155111]],
      ["ZM", [84532]], // one venue left: the strategy reports INSUFFICIENT_ACTIVE_VENUES for this stock
    ]);
  });

  it("raises the minimum net profit per stock, and never lowers it or touches another limit", () => {
    const c = control({ minNetProfit: { ZM: "3", NVDA: "0.5", AAPL: "oops" } });
    const zm = policyFor(policy, "ZM", c);
    expect(zm.minNetProfit).toBe(3n * QUOTE);
    expect({ ...zm, minNetProfit: policy.minNetProfit }).toEqual(policy);
    expect(policyFor(policy, "NVDA", c)).toBe(policy); // below the bot's own $1
    expect(policyFor(policy, "AAPL", c)).toBe(policy); // not a number
    expect(policyFor(policy, "MSFT", c)).toBe(policy); // no setting
  });
});

describe("bot: control minimum gap", () => {
  it("reads a whole number of basis points per stock, else no extra rule", () => {
    const c = control({ minGapBps: { ZM: 150, NVDA: 0 } });
    expect(minGapFor("ZM", c)).toBe(150);
    expect(minGapFor("NVDA", c)).toBe(0);
    expect(minGapFor("AAPL", c)).toBe(0);
    expect(minGapFor("ZM", null)).toBe(0);
    expect(minGapFor("ZM", control({}))).toBe(0); // record from a bot before the gap setting
    expect(minGapFor("ZM", control({ minGapBps: { ZM: 1.5 } }))).toBe(0);
  });
});

describe("control CLI arguments", () => {
  const chains = { base: 84532, unichain: 1301, sepolia: 11155111 };
  it("maps words to commands", () => {
    expect(parseControlArgs(["show"], chains)).toEqual({ kind: "show" });
    expect(parseControlArgs(["threshold", "3"], chains)).toEqual({ kind: "command", body: { action: "set_min_net_profit", value: "3" } });
    expect(parseControlArgs(["threshold", "2.5", "ZM", "--ttl", "3600", "--reason", "gas is up"], chains)).toEqual({
      kind: "command",
      body: { action: "set_min_net_profit", value: "2.5", ticker: "ZM", ttlSec: 3600, reason: "gas is up" },
    });
    expect(parseControlArgs(["threshold", "clear", "ZM"], chains)).toEqual({ kind: "command", body: { action: "clear_min_net_profit", ticker: "ZM" } });
    expect(parseControlArgs(["pause", "unichain"], chains)).toEqual({ kind: "command", body: { action: "pause_chain", chainId: 1301 } });
    expect(parseControlArgs(["resume", "1301"], chains)).toEqual({ kind: "command", body: { action: "resume_chain", chainId: 1301 } });
    expect(parseControlArgs(["focus", "base", "sepolia"], chains)).toEqual({ kind: "command", body: { action: "focus_chains", chainIds: [84532, 11155111] } });
    expect(parseControlArgs(["focus", "clear"], chains)).toEqual({ kind: "command", body: { action: "clear_focus" } });
    expect(parseControlArgs(["reset"], chains)).toEqual({ kind: "command", body: { action: "reset" } });
    expect(parseControlArgs(["gap", "1.5", "zm"], chains)).toEqual({ kind: "command", body: { action: "set_min_gap", bps: 150, ticker: "ZM" } });
    expect(parseControlArgs(["gap", "2"], chains)).toEqual({ kind: "command", body: { action: "set_min_gap", bps: 200 } });
    expect(parseControlArgs(["gap", "clear"], chains)).toEqual({ kind: "command", body: { action: "clear_min_gap" } });
  });
  it("rejects what it does not understand", () => {
    expect(() => parseControlArgs(["pause", "mars"], chains)).toThrow(/unknown chain/);
    expect(() => parseControlArgs(["threshold"], chains)).toThrow(/usage/i);
    expect(() => parseControlArgs(["gap", "1.234"], chains)).toThrow(/up to 2 decimals/);
    expect(() => parseControlArgs(["dance"], chains)).toThrow(/usage/i);
    expect(() => parseControlArgs(["pause", "base", "--ttl", "soon"], chains)).toThrow(/--ttl/);
  });
});
