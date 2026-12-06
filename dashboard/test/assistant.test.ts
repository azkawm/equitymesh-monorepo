/* eslint-disable @typescript-eslint/no-explicit-any -- assertions on loose JSON */
import { addMessages, createConversation, createGuest, createPending, createUser, GUEST_TTL_MS, guestUser, listConversations, listMessages, openDb, recordUsage, type Db, type User } from "@equitymesh/db";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { confirmPending, cancelPending } from "../lib/server/assistant/confirm";
import { LIMITS, type AssistantEnv } from "../lib/server/assistant/config";
import { runTurn } from "../lib/server/assistant/turn";

// The assistant's guardrails (docs/AI_SPEC.md sections 3, 4, 6 and 9), against a scripted model and
// fake read / control APIs: nothing here calls OpenRouter or the real bot.

const TOKEN = "control-token-for-tests-0123456789";
const KEY = "sk-or-test-key";
const ENV: AssistantEnv = { apiKey: KEY, model: "test/model", controlToken: TOKEN };
const T0 = Date.parse("2026-12-06T10:00:00.000Z");
// One clock for the whole file. Proposals are created at T0 and live 10 minutes, so confirming them
// against the real clock passed only until 2026-12-06 10:10 UTC and failed ever after.
const T_CONFIRM = T0 + 5_000;
const SCOPE = { chainIds: [84532, 1301, 11155111], tickers: ["NVDA", "ZM"] };
const CHAINS = [
  { chainId: 84532, name: "Base Sepolia" },
  { chainId: 1301, name: "Unichain Sepolia" },
  { chainId: 11155111, name: "Sepolia" },
];

let db: Db;
let operator: User;
let viewer: User;

beforeEach(async () => {
  db = await openDb({ url: pathToFileURL(path.join(mkdtempSync(path.join(os.tmpdir(), "em-ai-")), "t.db")).href });
  operator = await createUser(db, "willi", "a long test password", "operator", T0);
  viewer = await createUser(db, "ana", "a long test password", "viewer", T0);
});

type Call = { name: string; args: Record<string, unknown> };
const toolCall = (c: Call, i = 0) => ({ id: `call_${i}_${c.name}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } });

/** A fake world: a model that plays back `script`, the read API, and the control API. */
function world(script: ({ calls: Call[] } | { text: string })[], opts: { control?: (body: any) => { status: number; json: unknown }; appliedAt?: () => string } = {}) {
  const modelRequests: any[] = [];
  const controlPosts: any[] = [];
  let step = 0;
  let appliedAt = new Date(T0 - 60_000).toISOString();
  const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
  const controlView = () => ({
    writable: true,
    limits: { maxMinNetProfit: 50, maxMinGapBps: 500, minActiveChains: 2, defaultPauseTtlSec: 86400, maxTtlSec: 604800 },
    settings: { minNetProfit: { global: null, perStock: {} }, minGapBps: { global: null, perStock: {} }, pausedChains: [], focus: null },
    applied: {
      at: opts.appliedAt?.() ?? appliedAt,
      effective: { activeChainIds: [84532, 11155111], skippedChains: [], minNetProfit: { NVDA: "1", ZM: "1" }, minGapBps: { NVDA: 0, ZM: 0 }, ignored: [] },
      scope: SCOPE,
      defaultMinNetProfit: "1",
      chains: CHAINS,
    },
    log: [],
  });
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith("https://openrouter.ai/")) {
      const body = JSON.parse(String(init?.body));
      modelRequests.push(body);
      const s = script[step++] ?? { text: "(script ended)" };
      const message = "calls" in s ? { role: "assistant", content: null, tool_calls: s.calls.map(toolCall) } : { role: "assistant", content: s.text };
      return json({ model: "test/model", choices: [{ message, finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.0001 } });
    }
    const u = new URL(url);
    if (u.host === "ctl.test" && u.pathname === "/api/control" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      controlPosts.push({ body, auth: (init.headers as Record<string, string>).authorization });
      const r = opts.control?.(body) ?? { status: 200, json: { ok: true } };
      if (r.status === 200) appliedAt = new Date(T_CONFIRM + 1000).toISOString(); // the bot picks it up in its next cycle
      return json(r.json, r.status);
    }
    if (u.pathname === "/api/control") return json(controlView());
    if (u.pathname === "/api/health") return json({ ok: true, bot: { alive: true, breakerOpen: false, lastCycleAt: null, lastCycleAgeSec: 5, staleAfterSec: 120 } });
    if (u.pathname === "/api/metrics")
      return json({
        window: "24h",
        cycles: 100,
        byOutcome: {},
        noActionByReason: { NO_GROSS_EDGE: 90 },
        opportunities: 3,
        approved: 2,
        rejected: 1,
        rejectionsByReason: { NET_PROFIT_BELOW_MINIMUM: 1 },
        execution: { attempted: 2, executed: 2, partial: 0, failed: 0, successRate: 1, simulated: 0 },
        pnl: { trades: 2, estimatedNet: "20000000", actualNet: "20465350" },
        latency: { avgDecisionMs: null, maxDecisionMs: null },
        gap: { avgBeforeBps: 200, avgAfterBps: 129 },
        perStock: [{ ticker: "NVDA", evaluations: 100, opportunities: 3, trades: 2, actualNet: "20465350", lastGapBps: 0 }],
      });
    return json({ error: "not found" }, 404);
  }) as typeof fetch;
  return { fetchImpl, modelRequests, controlPosts };
}

const turn = (w: ReturnType<typeof world>, user: User, message: string, conversationId?: string, env = ENV) =>
  runTurn({ db, user, env, readBase: "http://api.test", fetchImpl: w.fetchImpl, now: () => T0 }, { message, conversationId });
const confirm = (w: ReturnType<typeof world>, user: User, id: string, env = ENV) =>
  confirmPending({ db, user, env, controlBase: "http://ctl.test", fetchImpl: w.fetchImpl, now: () => T_CONFIRM, sleep: async () => {} }, id);

describe("assistant: answering", () => {
  it("answers from a tool whose numbers are already in display units (R6, R8), and records the cost", async () => {
    const w = world([{ calls: [{ name: "get_metrics", args: { window: "24h" } }] }, { text: "In the last 24 hours the bot realized +20.46 mUSDT." }]);
    const r = await turn(w, operator, "how much did we make today?");
    expect(r.reply).toMatch(/\+20\.46 mUSDT/);
    expect(r.pending).toBeNull();
    const toolResult = w.modelRequests[1].messages.at(-1);
    expect(toolResult.role).toBe("tool");
    expect(JSON.parse(toolResult.content).data).toMatchObject({ realizedNet: "+20.46 mUSDT", window: "last 24h", averageGapBeforeToAfterOnExecutedTrades: "2.00% -> 1.29%" });
    expect(JSON.parse(toolResult.content).data.execution.successRate).toBe("100%");
  });

  it("offers change tools to operators only", async () => {
    const w = world([{ text: "hi" }, { text: "hi" }]);
    await turn(w, operator, "hello");
    await turn(w, viewer, "hello");
    const names = (req: any) => req.tools.map((t: any) => t.function.name);
    expect(names(w.modelRequests[0])).toContain("pause_chain");
    expect(names(w.modelRequests[1])).not.toContain("pause_chain");
    expect(names(w.modelRequests[1])).toContain("get_metrics");
  });

  it("tells the model the chains the bot actually reported, not a fixed list", async () => {
    const w = world([{ text: "ok" }]);
    await turn(w, operator, "which chains?");
    expect(w.modelRequests[0].messages[0].content).toContain("Base Sepolia (84532), Unichain Sepolia (1301), Sepolia (11155111)");
  });

  it("keeps the API key and the control token out of everything the model receives", async () => {
    const w = world([{ text: "ok" }]);
    await turn(w, operator, "status?");
    const sent = JSON.stringify(w.modelRequests);
    expect(sent).not.toContain(KEY);
    expect(sent).not.toContain(TOKEN);
  });
});

describe("assistant: proposing and confirming changes", () => {
  it("a change tool only queues a proposal written by code; nothing reaches the control API (R1)", async () => {
    const w = world([{ calls: [{ name: "pause_chain", args: { chainId: 1301, reason: "RPC keeps failing" } }] }, { text: "I'll pause Unichain Sepolia for 24 hours. Please confirm below." }]);
    const r = await turn(w, operator, "stop trading on unichain, its RPC keeps failing");
    expect(r.pending).toMatchObject({ summaries: ["Pause Unichain Sepolia for 24 hours: the bot will not read or trade it."], reason: "RPC keeps failing", confirmsNeeded: 1, status: "pending" });
    expect(w.controlPosts).toEqual([]);
    const toolResult = JSON.parse(w.modelRequests[1].messages.at(-1).content);
    expect(toolResult.status).toBe("awaiting_user_confirmation");
  });

  it("confirming sends the command with actor and reason (R3), checks the bot applied it (R5), and runs only once", async () => {
    const w = world([{ calls: [{ name: "pause_chain", args: { chainId: 1301, reason: "RPC keeps failing" } }] }, { text: "Confirm below." }]);
    const r = await turn(w, operator, "pause unichain");
    const out = await confirm(w, operator, r.pending!.id);
    expect(out.status).toBe("done");
    expect(w.controlPosts).toEqual([{ body: { action: "pause_chain", chainId: 1301, actor: "chat-ai (willi)", reason: "RPC keeps failing" }, auth: `Bearer ${TOKEN}` }]);
    expect((out as any).lines[0]).toMatch(/^Done: Pause Unichain Sepolia/);
    expect((out as any).lines[1]).toMatch(/^The bot applied it in its cycle at .*: trading Base Sepolia, Sepolia\./);
    await expect(confirm(w, operator, r.pending!.id)).rejects.toMatchObject({ status: 409 });
    expect(w.controlPosts).toHaveLength(1);
    // the model sees the outcome in the next turn, so it cannot claim something else happened
    const chat = await listMessages(db, r.conversationId, { kind: "chat" });
    expect((chat.at(-1)!.body as any).content).toMatch(/^Result of the confirmed change:\nDone: Pause Unichain Sepolia/);
  });

  it("a reset or several changes need a second confirmation before anything is sent (R2)", async () => {
    const w = world([
      { calls: [{ name: "set_min_net_profit", args: { value: "3", ticker: "ZM", ttlSec: 3600, reason: "only big ZM trades" } }, { name: "set_min_gap", args: { percent: 1.5, reason: "only big ZM trades" } }] },
      { text: "Two changes, confirm below." },
    ]);
    const r = await turn(w, operator, "only trade ZM above 3 for an hour, and only gaps above 1.5%");
    expect(r.pending!.summaries).toEqual([
      "Set the minimum net profit to 3 mUSDT for ZM for 1 hour (other stocks unchanged).",
      "Only consider a stock when its cross-chain gap is at least 1.5% until changed (every stock).",
    ]);
    expect(r.pending!.confirmsNeeded).toBe(2);
    expect(await confirm(w, operator, r.pending!.id)).toMatchObject({ status: "needs_second_confirmation" });
    expect(w.controlPosts).toEqual([]);
    expect(await confirm(w, operator, r.pending!.id)).toMatchObject({ status: "done" });
    expect(w.controlPosts.map((p) => p.body.action)).toEqual(["set_min_net_profit", "set_min_gap"]);
    expect(w.controlPosts[1].body.bps).toBe(150);

    const reset = world([{ calls: [{ name: "reset_settings", args: { reason: "undo my changes" } }] }, { text: "Confirm the reset below." }]);
    expect((await turn(reset, operator, "undo my changes")).pending!.confirmsNeeded).toBe(2);
  });

  it("reports the bot's refusal as it is and stops there (R4)", async () => {
    const w = world([{ calls: [{ name: "pause_chain", args: { chainId: 84532, reason: "test" } }] }, { text: "Confirm below." }], {
      control: () => ({ status: 422, json: { error: "cannot pause chain 84532: fewer than 2 chains would stay active" } }),
    });
    const r = await turn(w, operator, "pause base too");
    const out = await confirm(w, operator, r.pending!.id);
    expect(out).toMatchObject({ status: "failed" });
    expect((out as any).lines).toEqual([expect.stringContaining('The bot refused: "cannot pause chain 84532: fewer than 2 chains would stay active".')]);
  });

  it("rejects bad arguments back to the model, without a proposal", async () => {
    const w = world([
      { calls: [{ name: "set_min_net_profit", args: { value: "5000", reason: "x" } }, { name: "pause_chain", args: { chainId: 999, reason: "x" } }, { name: "set_min_gap", args: { percent: 9, reason: "x" } }] },
      { text: "Those values are outside the limits." },
    ]);
    const r = await turn(w, operator, "set the threshold to 5000");
    expect(r.pending).toBeNull();
    const errors = w.modelRequests[1].messages.filter((m: any) => m.role === "tool").map((m: any) => JSON.parse(m.content).error);
    expect(errors).toEqual([expect.stringMatching(/0 to 50/), expect.stringMatching(/unknown chain 999/), expect.stringMatching(/from 0 to 5/)]);
  });

  it("a viewer cannot get a change through, even if the model tries", async () => {
    const w = world([{ calls: [{ name: "pause_chain", args: { chainId: 1301, reason: "x" } }] }, { text: "I cannot change settings for you." }]);
    const r = await turn(w, viewer, "pause unichain");
    expect(r.pending).toBeNull();
    expect(JSON.parse(w.modelRequests[1].messages.at(-1).content).error).toMatch(/viewer role/);
  });

  it("only the owner can confirm or cancel; cancelling sends nothing", async () => {
    const other = await createUser(db, "bob", "a long test password", "operator", T0);
    const w = world([{ calls: [{ name: "clear_focus", args: { reason: "x" } }] }, { text: "Confirm below." }]);
    const r = await turn(w, operator, "clear the focus");
    await expect(confirm(w, other, r.pending!.id)).rejects.toMatchObject({ status: 404 });
    await cancelPending({ db, user: operator }, r.pending!.id);
    await expect(confirm(w, operator, r.pending!.id)).rejects.toMatchObject({ status: 409 });
    expect(w.controlPosts).toEqual([]);
  });

  it("without CONTROL_TOKEN changes are off: said plainly, nothing sent (section 6)", async () => {
    const w = world([{ calls: [{ name: "clear_focus", args: { reason: "x" } }] }, { text: "Confirm below." }]);
    const r = await turn(w, operator, "clear the focus");
    const out = await confirm(w, operator, r.pending!.id, { ...ENV, controlToken: null });
    expect(out).toMatchObject({ status: "failed", lines: [expect.stringMatching(/switched off on the server/)] });
    expect(w.controlPosts).toEqual([]);
  });

  it("says when the bot has not applied a change in time, instead of claiming success (R5)", async () => {
    const w = world([{ calls: [{ name: "clear_focus", args: { reason: "x" } }] }, { text: "Confirm below." }], { appliedAt: () => "2020-01-01T00:00:00.000Z" }); // the bot never reports a newer cycle
    const r = await turn(w, operator, "clear focus");
    let t = T_CONFIRM;
    const out = await confirmPending(
      { db, user: operator, env: ENV, controlBase: "http://ctl.test", fetchImpl: w.fetchImpl, now: () => t, sleep: async (ms) => void (t += ms) },
      r.pending!.id,
    );
    expect((out as any).lines.at(-1)).toMatch(/stored, but the bot has not applied it within 20 s/);
  });

  it("an expired proposal cannot be confirmed", async () => {
    const c = await createConversation(db, operator.id, "t", T0);
    const p = await createPending(db, { conversationId: c.id, userId: operator.id, commands: [{ body: { action: "clear_focus" }, summary: "x", reason: "x" }], reason: "x", confirmsNeeded: 1, ttlMs: -1 }, T0);
    await expect(confirm(world([]), operator, p.id)).rejects.toMatchObject({ status: 410 });
  });
});

describe("assistant: limits", () => {
  it("is off without an OpenRouter key", async () => {
    await expect(turn(world([]), operator, "hi", undefined, { ...ENV, apiKey: null })).rejects.toMatchObject({ status: 503 });
  });

  it("caps messages per user per hour", async () => {
    const c = await createConversation(db, operator.id, "t", T0);
    await addMessages(db, c.id, operator.id, Array.from({ length: LIMITS.messagesPerUserPerHour }, () => ({ kind: "chat" as const, role: "user", body: { role: "user", content: "x" } })), T0 - 60_000);
    await expect(turn(world([{ text: "x" }]), operator, "one more")).rejects.toMatchObject({ status: 429 });
    expect((await turn(world([{ text: "x" }]), viewer, "another user is fine")).reply).toBe("x");
  });

  it("stops at the team's daily budget", async () => {
    await recordUsage(db, { userId: viewer.id, model: "m", promptTokens: 1, completionTokens: 1, costUsd: LIMITS.dailyUsd, estimated: false }, T0 - 1000);
    await expect(turn(world([{ text: "x" }]), operator, "hi")).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/daily assistant budget/) });
  });

  it("caps confirmed changes per user per hour", async () => {
    const w = world([
      ...Array.from({ length: LIMITS.changesPerUserPerHour + 1 }, () => [{ calls: [{ name: "clear_focus", args: { reason: "x" } }] }, { text: "Confirm below." }]).flat(),
    ]);
    let conv: string | undefined;
    for (let i = 0; i < LIMITS.changesPerUserPerHour; i++) {
      const r = await turn(w, operator, `clear focus ${i}`, conv);
      conv = r.conversationId;
      await confirm(w, operator, r.pending!.id);
    }
    const r = await turn(w, operator, "clear focus again", conv);
    await expect(confirm(w, operator, r.pending!.id)).rejects.toMatchObject({ status: 429 });
    expect(w.controlPosts).toHaveLength(LIMITS.changesPerUserPerHour);
  });
});

describe("assistant: guests (not signed in)", () => {
  const guestTurn = (w: ReturnType<typeof world>, user: User, message: string, client: string) =>
    runTurn({ db, user, env: ENV, readBase: "http://api.test", client, fetchImpl: w.fetchImpl, now: () => T0 }, { message });

  it("can ask with the read tools only; a change attempt is refused and nothing is proposed", async () => {
    const { user: guest } = await createGuest(db, "198.51.100.1", T0);
    const w = world([{ calls: [{ name: "pause_chain", args: { chainId: 1301, reason: "x" } }] }, { text: "Sign in to change settings." }]);
    const r = await guestTurn(w, guest, "pause unichain", "198.51.100.1");
    expect(w.modelRequests[0].tools.map((t: any) => t.function.name)).not.toContain("pause_chain");
    expect(w.modelRequests[0].messages[0].content).toContain("a guest who is not signed in");
    expect(JSON.parse(w.modelRequests[1].messages.at(-1).content).error).toBeTruthy();
    expect(r.pending).toBeNull();
    expect(w.controlPosts).toHaveLength(0);
  });

  it("limits guests per address, not per cookie: a new cookie does not reset it", async () => {
    const a = (await createGuest(db, "198.51.100.2", T0)).user;
    const b = (await createGuest(db, "198.51.100.2", T0)).user;
    const c = await createConversation(db, a.id, "t", T0);
    await addMessages(db, c.id, a.id, Array.from({ length: LIMITS.guestMessagesPerAddressPerHour }, () => ({ kind: "chat" as const, role: "user", body: { role: "user", content: "x" } })), T0 - 60_000);
    await expect(guestTurn(world([{ text: "x" }]), b, "one more", "198.51.100.2")).rejects.toMatchObject({ status: 429 });
    const other = (await createGuest(db, "198.51.100.3", T0)).user;
    expect((await guestTurn(world([{ text: "x" }]), other, "hi", "198.51.100.3")).reply).toBe("x");
  });

  it("guests stop at their own share of the daily budget; signed-in users can still ask", async () => {
    const { user: guest } = await createGuest(db, "198.51.100.4", T0);
    await recordUsage(db, { userId: guest.id, model: "m", promptTokens: 1, completionTokens: 1, costUsd: LIMITS.guestDailyUsd, estimated: false }, T0 - 1000);
    await expect(guestTurn(world([{ text: "x" }]), guest, "hi", "198.51.100.4")).rejects.toMatchObject({ status: 429, message: expect.stringMatching(/budget for guests/) });
    expect((await turn(world([{ text: "x" }]), operator, "hi")).reply).toBe("x");
  });

  it("keeps a guest's conversations to that guest, and forgets them after the cookie expires", async () => {
    const g = await createGuest(db, "198.51.100.5", T0);
    const r = await guestTurn(world([{ text: "x" }]), g.user, "hi", "198.51.100.5");
    expect(await guestUser(db, g.token, T0)).toMatchObject({ id: g.user.id, guest: true, role: "viewer" });
    expect(await listConversations(db, operator.id)).toHaveLength(0);
    expect(await guestUser(db, g.token, T0 + GUEST_TTL_MS)).toBeNull();
    await createGuest(db, "198.51.100.6", T0 + GUEST_TTL_MS); // a new guest clears out expired ones
    expect(await listConversations(db, g.user.id)).toHaveLength(0);
    expect(await listMessages(db, r.conversationId)).toHaveLength(0);
  });
});

describe("assistant: streaming", () => {
  /** An OpenRouter-style event stream, cut into arbitrary pieces like a real network would. */
  const sse = (events: unknown[], cutEvery = 7) => {
    const text = [": OPENROUTER PROCESSING\n\n", ...events.map((e) => `data: ${JSON.stringify(e)}\n\n`), "data: [DONE]\n\n"].join("");
    const bytes = new TextEncoder().encode(text);
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        for (let i = 0; i < bytes.length; i += cutEvery) c.enqueue(bytes.slice(i, i + cutEvery));
        c.close();
      },
    });
    return new Response(body, { headers: { "content-type": "text/event-stream" } });
  };
  const text = (t: string) => ({ choices: [{ delta: { content: t } }] });

  it("passes text on as it arrives and puts tool calls and the cost back together", async () => {
    const { chatCompletion } = await import("../lib/server/assistant/openrouter");
    const fetchImpl = (async () =>
      sse([
        { model: "deepseek/x", choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", function: { name: "get_", arguments: '{"win' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { name: "metrics", arguments: 'dow":"24h"}' } }] } }] },
        { choices: [{ delta: {} }], usage: { prompt_tokens: 50, completion_tokens: 9, cost: 0.00004 } },
      ])) as typeof fetch;
    const tool = await chatCompletion({ apiKey: "k", model: "m", messages: [], tools: [] }, fetchImpl, () => {});
    expect(tool.message.tool_calls).toEqual([{ id: "call_1", type: "function", function: { name: "get_metrics", arguments: '{"window":"24h"}' } }]);
    expect(tool.usage).toEqual({ promptTokens: 50, completionTokens: 9, costUsd: 0.00004, estimated: false });
    expect(tool.model).toBe("deepseek/x");

    const pieces: string[] = [];
    const answer = await chatCompletion({ apiKey: "k", model: "m", messages: [], tools: [] }, (async () => sse([text("In the last "), text("24 hours "), text("the bot…")], 3)) as typeof fetch, (t) => pieces.push(t));
    expect(pieces).toEqual(["In the last ", "24 hours ", "the bot…"]);
    expect(answer.message.content).toBe("In the last 24 hours the bot…");
    expect(answer.usage.estimated).toBe(true); // no usage chunk: counted high for the cap
  });

  it("an error inside the stream becomes an error, not a half answer", async () => {
    const { chatCompletion, ModelError } = await import("../lib/server/assistant/openrouter");
    const fetchImpl = (async () => sse([text("partial "), { error: { message: "provider overloaded" } }])) as typeof fetch;
    await expect(chatCompletion({ apiKey: "k", model: "m", messages: [], tools: [] }, fetchImpl, () => {})).rejects.toBeInstanceOf(ModelError);
  });

  it("a streamed turn shows the tool status, then the text, and stores the same reply", async () => {
    const w = world([]);
    let call = 0;
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).startsWith("https://openrouter.ai/")) return w.fetchImpl(input, init);
      call++;
      return call === 1
        ? sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "get_metrics", arguments: '{"window":"24h"}' } }] } }] }])
        : sse([text("Realized "), text("+20.46 mUSDT.")]);
    }) as typeof fetch;
    const events: unknown[] = [];
    const r = await runTurn({ db, user: operator, env: ENV, readBase: "http://api.test", fetchImpl, now: () => T0, onEvent: (e) => events.push(e) }, { message: "profit?" });
    expect(events).toEqual([{ type: "status", text: "Reading the bot's results" }, { type: "delta", text: "Realized " }, { type: "delta", text: "+20.46 mUSDT." }]);
    expect(r.reply).toBe("Realized +20.46 mUSDT.");
  });
});
