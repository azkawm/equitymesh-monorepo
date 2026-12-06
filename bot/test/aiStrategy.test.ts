import { describe, expect, it } from "vitest";
import { openRouterComplete, ModelError, type CompleteFn } from "../src/ai/model";
import { parseEnv } from "../src/config/env";
import { policyFromEnv } from "../src/config/policy";
import { evaluateProposal, type HookState } from "../src/risk/riskEngine";
import { AI_ID, aiStrategy, buildCandidates, candidatesHash, modelInput, parseChoice } from "../src/strategy/ai";
import { baselineStrategy } from "../src/strategy/baseline";
import { buildContext, type Proposal } from "../src/strategy/types";
import { localQuoter, market, QUOTE, SCENARIO_1, SCENARIO_3, STOCK, venue } from "./fixtures";

const policy = policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: "0x" + "11".repeat(32) }));
const liveHook: HookState = { paused: false, maxQuotePerSwap: 25_000n * QUOTE, maxStockPerSwap: 153n * STOCK };

/** Base 176.40 (cheapest), Ethereum 180.00, Unichain 183.60 (richest): three routes with a positive gross. */
const threeVenues = () => market([venue(84532, SCENARIO_1.base), venue(11155111, 180_00000000n), venue(1301, SCENARIO_1.uni)]);

const reply = (content: string, model = "test/model") => ({ content, model, usage: { promptTokens: 700, completionTokens: 40, costUsd: 0.0001 }, latencyMs: 25 });
const say = (content: string): CompleteFn => async () => reply(content);
const select = (id: string, reasonCode = "NET_AFTER_COSTS") => JSON.stringify({ action: "SELECT", candidateId: id, reasonCode, rationale: "best net after costs" });
const WAIT = JSON.stringify({ action: "WAIT", candidateId: null, reasonCode: "UNCERTAIN", rationale: "gap too thin" });

const opts = (complete: CompleteFn, over: Partial<Parameters<typeof aiStrategy>[0]> = {}) => ({
  complete,
  model: "test/model",
  mode: "ai" as const,
  maxCandidates: 6,
  maxQuoteIn: 500n * QUOTE,
  maxCallsPerHour: 100,
  ...over,
});

async function propose(strategy: ReturnType<typeof aiStrategy>, m = threeVenues(), calls = { n: 0 }) {
  return strategy.propose({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote: localQuoter(m, calls) });
}

describe("candidates", () => {
  it("covers every richer-sell route, at three sizes, capped by AI_MAX_QUOTE_IN", async () => {
    const m = threeVenues();
    const cs = await buildCandidates(m, localQuoter(m), 12, 500n * QUOTE);
    expect(cs.length).toBeGreaterThan(3);
    expect(cs.every((c) => c.quoteIn <= 500n * QUOTE && c.expectedGross > 0n)).toBe(true);
    const routes = new Set(cs.map((c) => `${c.buyChainId}>${c.sellChainId}`));
    expect(routes).toEqual(new Set(["84532>1301", "84532>11155111", "11155111>1301"]));
    expect(new Set(cs.map((c) => c.id)).size).toBe(cs.length); // unique ids
  });

  it("is ranked by quoted gross and limited to the requested count", async () => {
    const m = threeVenues();
    const cs = await buildCandidates(m, localQuoter(m), 3, 25_000n * QUOTE);
    expect(cs).toHaveLength(3);
    for (let i = 1; i < cs.length; i++) expect(cs[i - 1]!.expectedGross >= cs[i]!.expectedGross).toBe(true);
  });

  it("with a focus chain, offers only routes that buy or sell there", async () => {
    const m = threeVenues();
    const cs = await buildCandidates(m, localQuoter(m), 12, 500n * QUOTE, 11155111);
    expect(cs.length).toBeGreaterThan(0);
    expect(new Set(cs.map((c) => `${c.buyChainId}>${c.sellChainId}`))).toEqual(new Set(["84532>11155111", "11155111>1301"]));
  });

  it("drops a candidate whose live quote fails instead of failing the whole selection", async () => {
    const m = threeVenues();
    const ok = localQuoter(m);
    const flaky: typeof ok = async (chainId, toStock, amount) => {
      if (chainId === 1301) throw new Error("Requested resource not found");
      return ok(chainId, toStock, amount);
    };
    const cs = await buildCandidates(m, flaky, 12, 500n * QUOTE);
    expect(cs.length).toBeGreaterThan(0);
    expect(cs.every((c) => c.buyChainId !== 1301 && c.sellChainId !== 1301)).toBe(true);
  });

  it("throws when every candidate quote fails, so the cycle reports AI_ERROR rather than no edge", async () => {
    const m = threeVenues();
    const down = async () => {
      throw new Error("rpc down");
    };
    await expect(buildCandidates(m, down, 12, 500n * QUOTE)).rejects.toThrow(/every candidate quote failed: rpc down/);
    const p = await aiStrategy(opts(say(select("c1")))).propose({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote: down });
    expect(p).toMatchObject({ action: "NO_ACTION", reasonCode: "AI_ERROR" });
  });

  it("the digest changes when the candidate set changes", async () => {
    const m = threeVenues();
    const a = await buildCandidates(m, localQuoter(m), 6, 500n * QUOTE);
    const b = await buildCandidates(m, localQuoter(m), 6, 250n * QUOTE);
    expect(candidatesHash(a)).toBe(candidatesHash(a));
    expect(candidatesHash(a)).not.toBe(candidatesHash(b));
  });

  it("the model's input has candidate ids, USD amounts and no addresses, keys or calldata", async () => {
    const m = threeVenues();
    const cs = await buildCandidates(m, localQuoter(m), 6, 500n * QUOTE);
    const text = JSON.stringify(modelInput({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote: localQuoter(m) }, cs));
    expect(text).toContain('"id":"c1"');
    expect(text).toContain("Unichain Sepolia");
    expect(text).not.toMatch(/0x[0-9a-fA-F]{8,}/);
    expect(text).not.toMatch(/private|calldata|secret/i);
  });
});

describe("ai-selector-v1 (primary): the model's pick becomes the proposal", () => {
  it("SELECT c1 proposes that candidate's route, size and quoted amounts", async () => {
    const m = threeVenues();
    const cs = await buildCandidates(m, localQuoter(m), 6, 500n * QUOTE);
    const p = await propose(aiStrategy(opts(say(select("c1")))), m);
    expect(p.strategyId).toBe(AI_ID);
    expect(p.action).toBe("ARBITRAGE");
    expect([p.buyChainId, p.sellChainId, p.quoteIn, p.expectedGross]).toEqual([cs[0]!.buyChainId, cs[0]!.sellChainId, cs[0]!.quoteIn, cs[0]!.expectedGross]);
    expect(p.rationale).toContain("NET_AFTER_COSTS");
    expect(p.contextUsed.join(" ")).toMatch(/model:test\/model/);
    expect(p.contextUsed.join(" ")).toMatch(/candidates:[0-9a-f]{12}/);
  });

  it("the choice changes the action: a route the baseline would not take", async () => {
    const m = threeVenues();
    const cs = await buildCandidates(m, localQuoter(m), 6, 500n * QUOTE);
    const other = cs.find((c) => !(c.buyChainId === m.cheapestChainId && c.sellChainId === m.richestChainId))!;
    const base = await baselineStrategy.propose({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote: localQuoter(m) });
    const p = await propose(aiStrategy(opts(say(select(other.id)))), m);
    expect([p.buyChainId, p.sellChainId]).toEqual([other.buyChainId, other.sellChainId]);
    expect([p.buyChainId, p.sellChainId]).not.toEqual([base.buyChainId, base.sellChainId]);
    expect(p.contextUsed).toContain("baseline-route:different");
  });

  it("the choice changes the action: a smaller size than the baseline's", async () => {
    const m = market([venue(84532, SCENARIO_1.base), venue(1301, SCENARIO_1.uni)]);
    const cs = await buildCandidates(m, localQuoter(m), 6, 25_000n * QUOTE);
    const smallest = cs.reduce((a, b) => (b.quoteIn < a.quoteIn ? b : a));
    const base = await baselineStrategy.propose({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote: localQuoter(m) });
    const p = await propose(aiStrategy(opts(say(select(smallest.id)), { maxQuoteIn: 25_000n * QUOTE })), m);
    expect(p.quoteIn! < base.quoteIn!).toBe(true);
  });

  it("WAIT becomes a WAIT proposal with AI_WAIT and proposes no trade", async () => {
    const p = await propose(aiStrategy(opts(say(WAIT))));
    expect(p.action).toBe("WAIT");
    expect(p.reasonCode).toBe("AI_WAIT");
    expect(p.quoteIn).toBeNull();
  });

  it("calls the model only when there is something to choose between", async () => {
    let calls = 0;
    const m = market([venue(84532, SCENARIO_3.base), venue(1301, SCENARIO_3.uni)]); // 0.40% gap: below round-trip fees
    const p = await propose(aiStrategy(opts(async () => (calls++, reply(WAIT)))), m);
    expect(p.action).toBe("NO_ACTION");
    expect(p.reasonCode).toBe("NO_GROSS_EDGE");
    expect(calls).toBe(0);
  });

  it("one active venue: INSUFFICIENT_ACTIVE_VENUES, no model call", async () => {
    let calls = 0;
    const paused = venue(1301, SCENARIO_1.uni, { hook: { paused: true, maxQuotePerSwap: 0n, maxStockPerSwap: 0n } });
    const p = await propose(aiStrategy(opts(async () => (calls++, reply(WAIT)))), market([venue(84532, SCENARIO_1.base), paused]));
    expect(p.reasonCode).toBe("INSUFFICIENT_ACTIVE_VENUES");
    expect(calls).toBe(0);
  });
});

describe("ai-selector-v1: a bad model never produces a trade", () => {
  const cases: [string, string, string][] = [
    ["not JSON", "I think you should buy.", "AI_ERROR"],
    ["unknown candidate id", select("c99"), "AI_INVALID_CHOICE"],
    ["extra field (an amount the model invented)", JSON.stringify({ action: "SELECT", candidateId: "c1", reasonCode: "BALANCED", rationale: "x", quoteIn: "1000000000" }), "AI_ERROR"],
    ["unknown reason code", JSON.stringify({ action: "SELECT", candidateId: "c1", reasonCode: "YOLO", rationale: "x" }), "AI_ERROR"],
    ["WAIT that names a candidate", JSON.stringify({ action: "WAIT", candidateId: "c1", reasonCode: "UNCERTAIN", rationale: "x" }), "AI_ERROR"],
    ["empty rationale", JSON.stringify({ action: "SELECT", candidateId: "c1", reasonCode: "BALANCED", rationale: "" }), "AI_ERROR"],
  ];
  for (const [name, content, code] of cases) {
    it(`${name} -> NO_ACTION ${code}`, async () => {
      const p = await propose(aiStrategy(opts(say(content))));
      expect(p.action).toBe("NO_ACTION");
      expect(p.reasonCode).toBe(code);
      expect(p.quoteIn).toBeNull();
    });
  }

  it("a provider error or timeout -> NO_ACTION AI_ERROR", async () => {
    const p = await propose(aiStrategy(opts(async () => { throw new ModelError("model call timed out after 20000 ms", "timeout"); })));
    expect(p.action).toBe("NO_ACTION");
    expect(p.reasonCode).toBe("AI_ERROR");
  });

  it("tolerates a code fence around valid JSON", async () => {
    const p = await propose(aiStrategy(opts(say("```json\n" + select("c1") + "\n```"))));
    expect(p.action).toBe("ARBITRAGE");
  });

  it("stops proposing once the hourly call budget is used up", async () => {
    let t = 0;
    const s = aiStrategy(opts(say(select("c1")), { maxCallsPerHour: 2, now: () => t }));
    expect((await propose(s)).action).toBe("ARBITRAGE");
    expect((await propose(s)).action).toBe("ARBITRAGE");
    const third = await propose(s);
    expect(third.reasonCode).toBe("AI_BUDGET");
    t += 3_600_001; // an hour later the budget is back
    expect((await propose(s)).action).toBe("ARBITRAGE");
  });
});

describe("the risk engine still has the last word on the model's pick", () => {
  const check = (p: Proposal, m = threeVenues(), hook: HookState = liveHook) =>
    evaluateProposal(p, m, policy, { quote: localQuoter(m), readHookState: async () => hook, now: () => 1 });

  it("a sensible pick is approved by the 8 checks", async () => {
    const p = await propose(aiStrategy(opts(say(select("c1")), { maxQuoteIn: 5_000n * QUOTE })));
    const v = await check(p);
    expect(v.approved).toBe(true);
    expect(v.checks).toHaveLength(8);
  });

  it("a pick whose venue got paused after the model answered is rejected (VENUE_PAUSED)", async () => {
    const p = await propose(aiStrategy(opts(say(select("c1")), { maxQuoteIn: 5_000n * QUOTE })));
    const v = await check(p, threeVenues(), { ...liveHook, paused: true });
    expect(v.approved).toBe(false);
    expect(v.reasonCode).toBe("VENUE_PAUSED");
  });

  it("a thin pick (net below the minimum) is rejected, not forced through", async () => {
    const m = threeVenues();
    const cs = await buildCandidates(m, localQuoter(m), 12, 500n * QUOTE);
    const thinnest = cs.reduce((a, b) => (b.expectedGross < a.expectedGross ? b : a));
    const tiny = { ...policy, minNetProfit: thinnest.expectedGross * 10n };
    const p = await propose(aiStrategy(opts(say(select(thinnest.id)))), m);
    const v = await evaluateProposal(p, m, tiny, { quote: localQuoter(m), readHookState: async () => liveHook, now: () => 1 });
    expect(v.approved).toBe(false);
    expect(v.reasonCode).toBe("NET_PROFIT_BELOW_MINIMUM");
  });
});

describe("ai-shadow: the baseline trades, the model is only recorded", () => {
  it("returns the baseline's proposal and records the model's pick", async () => {
    const m = threeVenues();
    const base = await baselineStrategy.propose({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote: localQuoter(m) });
    const s = aiStrategy(opts(say(select("c2")), { mode: "ai-shadow" }));
    const p = await propose(s, m);
    expect(s.id).toBe("baseline-v1");
    expect(p.strategyId).toBe("baseline-v1");
    expect([p.buyChainId, p.sellChainId, p.quoteIn]).toEqual([base.buyChainId, base.sellChainId, base.quoteIn]);
    expect(p.contextUsed.some((c) => c.startsWith("ai-shadow:choice:c2"))).toBe(true);
    expect(p.contextUsed.some((c) => c.startsWith("ai-shadow:agrees-with-baseline:"))).toBe(true);
  });

  it("a model that WAITs does not stop the baseline's trade", async () => {
    const p = await propose(aiStrategy(opts(say(WAIT), { mode: "ai-shadow" })));
    expect(p.action).toBe("ARBITRAGE");
    expect(p.contextUsed).toContain("ai-shadow:choice:WAIT of " + p.contextUsed.find((c) => c.startsWith("ai-shadow:choice:WAIT of "))!.split(" of ")[1]);
  });

  it("a model failure never touches the baseline's trade", async () => {
    const p = await propose(aiStrategy(opts(async () => { throw new ModelError("model provider answered 500", "http"); }, { mode: "ai-shadow" })));
    expect(p.action).toBe("ARBITRAGE");
    expect(p.strategyId).toBe("baseline-v1");
    expect(p.contextUsed.some((c) => c.startsWith("ai-shadow:error"))).toBe(true);
  });
});

describe("parseChoice", () => {
  it("accepts the two valid shapes", () => {
    expect(parseChoice(select("c3")).action).toBe("SELECT");
    expect(parseChoice(WAIT).action).toBe("WAIT");
  });
  it("rejects text without JSON", () => {
    expect(() => parseChoice("no json here")).toThrow(ModelError);
  });
});

/** The ModelError a call rejects with (fails the test if it resolves). */
async function rejection(p: Promise<unknown>): Promise<ModelError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ModelError) return e;
    throw e;
  }
  throw new Error("expected the call to reject");
}

describe("OpenRouter client", () => {
  const cfg = { apiKey: "sk-or-secret-value", model: "test/model", baseUrl: "https://mock.example/v1/", timeoutMs: 2_000 };
  const ok = (body: unknown, status = 200) => async () => new Response(JSON.stringify(body), { status });

  it("sends the key in a header only, asks for JSON, and reads text, model and usage", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const f = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ model: "real/model", choices: [{ message: { content: "{}" } }], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.001 } }), { status: 200 });
    }) as unknown as typeof fetch;
    const r = await openRouterComplete(cfg, f)("sys", "user");
    expect(r).toMatchObject({ content: "{}", model: "real/model", usage: { promptTokens: 5, completionTokens: 2, costUsd: 0.001 } });
    expect(seen!.url).toBe("https://mock.example/v1/chat/completions");
    expect((seen!.init.headers as Record<string, string>).authorization).toBe("Bearer sk-or-secret-value");
    expect(String(seen!.init.body)).not.toContain("sk-or-secret-value");
    expect(JSON.parse(String(seen!.init.body))).toMatchObject({ temperature: 0, response_format: { type: "json_object" } });
  });

  it("an HTTP error carries the provider's message but never the key", async () => {
    const f = ok({ error: { message: "insufficient credits" } }, 402) as unknown as typeof fetch;
    const err = await rejection(openRouterComplete(cfg, f)("s", "u"));
    expect(err).toBeInstanceOf(ModelError);
    expect(err.kind).toBe("http");
    expect(err.message).toContain("402");
    expect(err.message).toContain("insufficient credits");
    expect(err.message).not.toContain("sk-or-secret-value");
  });

  it("a timeout becomes a ModelError of kind timeout", async () => {
    const f = (async () => {
      const e = new Error("aborted");
      e.name = "TimeoutError";
      throw e;
    }) as unknown as typeof fetch;
    const err = await rejection(openRouterComplete(cfg, f)("s", "u"));
    expect(err.kind).toBe("timeout");
  });

  it("an answer with no text is a bad_response", async () => {
    const f = ok({ choices: [{ message: { content: "" } }] }) as unknown as typeof fetch;
    const err = await rejection(openRouterComplete(cfg, f)("s", "u"));
    expect(err.kind).toBe("bad_response");
  });
});

describe("configuration", () => {
  const base = { BOT_PRIVATE_KEY: "0x" + "11".repeat(32) };
  it("defaults to the baseline strategy with a safe AI cap", () => {
    const e = parseEnv(base);
    expect(e.STRATEGY).toBe("baseline");
    expect(e.AI_MAX_QUOTE_IN).toBe("500");
    expect(e.AI_MAX_CALLS_PER_HOUR).toBe(1000); // four stocks every 15 s is up to 960 calls an hour
    expect(e.AI_FOCUS_CHAIN_ID).toBeUndefined();
    expect(parseEnv({ ...base, AI_FOCUS_CHAIN_ID: "296" }).AI_FOCUS_CHAIN_ID).toBe(296);
  });
  it("accepts the AI modes and rejects anything else", () => {
    expect(parseEnv({ ...base, STRATEGY: "ai-shadow" }).STRATEGY).toBe("ai-shadow");
    expect(parseEnv({ ...base, STRATEGY: "ai" }).STRATEGY).toBe("ai");
    expect(() => parseEnv({ ...base, STRATEGY: "yolo" })).toThrow(/Invalid bot configuration/);
  });
});
