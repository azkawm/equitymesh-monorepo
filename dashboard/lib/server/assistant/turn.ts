import {
  addMessages,
  costSince,
  createConversation,
  guestMessagesSince,
  createPending,
  getConversation,
  listMessages,
  recordUsage,
  userMessagesSince,
  type Db,
  type User,
} from "@equitymesh/db";
import { HttpError } from "../http";
import { LIMITS, utcDayStart, type AssistantEnv } from "./config";
import { chatCompletion, ModelError, type ChatMessage } from "./openrouter";
import { systemPrompt } from "./prompt";
import { CHANGE_TOOLS, READ_TOOLS, runTool, type Proposal } from "./tools";

// One chat turn: limits first, then the model with tools, then any proposed changes become one
// pending change the user has to confirm (confirm.ts). Everything the model saw and said is stored.

export interface PendingView {
  id: string;
  summaries: string[];
  reason: string | null;
  confirmsNeeded: number;
  confirms: number;
  status: string;
  expiresAt: string;
}

export interface TurnResult {
  conversationId: string;
  reply: string;
  pending: PendingView | null;
}

/** What the chat page shows while a turn runs (streamed by the chat route). */
export type TurnEvent = { type: "delta"; text: string } | { type: "reset" } | { type: "status"; text: string };

export interface TurnDeps {
  db: Db;
  user: User;
  env: AssistantEnv;
  readBase: string;
  /** the visitor's address (X-Real-IP); guests are limited per address */
  client?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  /** when given, the model's text is streamed here as it arrives */
  onEvent?: (e: TurnEvent) => void;
}

const TOOL_STATUS: Record<string, string> = {
  get_bot_settings: "Reading the bot's settings",
  get_metrics: "Reading the bot's results",
  get_gap: "Reading the gap history",
  get_markets: "Reading current prices",
  get_trades: "Reading recent trades",
  get_swaps: "Reading recent swaps",
  get_inventory: "Reading the bot's balances",
  get_health: "Checking the bot's health",
  get_cycle: "Reading the cycle",
};

/**
 * Everything that can refuse a turn before any cost: input, the assistant being on, the hourly and
 * daily limits. The chat route calls it before it starts streaming, so a refusal keeps its status code.
 */
export async function assertCanTurn(deps: Pick<TurnDeps, "db" | "user" | "env" | "now" | "client">, input: { message: string }): Promise<string> {
  const now = deps.now ?? Date.now;
  const text = input.message.trim();
  if (!text) throw new HttpError(400, "message is empty");
  if (text.length > LIMITS.maxUserMessageChars) throw new HttpError(400, `message is longer than ${LIMITS.maxUserMessageChars} characters`);
  if (!deps.env.apiKey) throw new HttpError(503, "the assistant is off on this server (OPENROUTER_API_KEY is not set); ask the operator");
  if (deps.user.guest) {
    if ((await guestMessagesSince(deps.db, deps.client ?? "local", now() - 3600_000)) >= LIMITS.guestMessagesPerAddressPerHour) {
      throw new HttpError(429, `guests can send ${LIMITS.guestMessagesPerAddressPerHour} messages an hour; try again later or sign in`);
    }
  } else if ((await userMessagesSince(deps.db, deps.user.id, now() - 3600_000)) >= LIMITS.messagesPerUserPerHour) {
    throw new HttpError(429, `you reached ${LIMITS.messagesPerUserPerHour} messages this hour; try again later`);
  }
  const over = await budgetUsed(deps.db, deps.user, now());
  if (over) throw new HttpError(429, `${over}; it resets at 00:00 UTC`);
  return text;
}

/** Why the daily budget stops this user, or null: the team's total, and for guests also their own share. */
async function budgetUsed(db: Db, user: User, now: number): Promise<string | null> {
  if ((await costSince(db, utcDayStart(now))) >= LIMITS.dailyUsd) return `the team's daily assistant budget (${LIMITS.dailyUsd} USD) is used up`;
  if (user.guest && (await costSince(db, utcDayStart(now), true)) >= LIMITS.guestDailyUsd) return `the daily budget for guests (${LIMITS.guestDailyUsd} USD) is used up; signed-in users can still ask`;
  return null;
}

export async function runTurn(deps: TurnDeps, input: { conversationId?: string; message: string }): Promise<TurnResult> {
  const { db, user, env } = deps;
  const now = deps.now ?? Date.now;
  const fetchImpl = deps.fetchImpl ?? fetch;
  const emit = deps.onEvent ?? (() => {});
  // limits before any cost
  const text = await assertCanTurn(deps, input);
  const apiKey = env.apiKey!;

  const conversation = input.conversationId ? await getConversation(db, user.id, input.conversationId) : await createConversation(db, user.id, text, now());
  if (!conversation) throw new HttpError(404, "conversation not found");

  // fields starting with "_" are for the UI only (e.g. _ui: "hidden") and never go to the model
  const history = (await listMessages(db, conversation.id, { kind: "chat", lastN: LIMITS.historyMessages })).map(
    (m) => Object.fromEntries(Object.entries(m.body as Record<string, unknown>).filter(([k]) => !k.startsWith("_"))) as ChatMessage,
  );
  // a history cut can start inside a tool exchange: drop leading tool / tool-call messages the model cannot pair
  while (history.length && (history[0]!.role === "tool" || (history[0]!.role === "assistant" && "tool_calls" in history[0]! && history[0]!.tool_calls))) history.shift();

  const userMsg: ChatMessage = { role: "user", content: text };
  await addMessages(db, conversation.id, user.id, [{ kind: "chat", role: "user", body: userMsg }], now());

  const tools = user.role === "operator" ? [...READ_TOOLS, ...CHANGE_TOOLS] : READ_TOOLS;
  const messages: ChatMessage[] = [{ role: "system", content: systemPrompt(user, new Date(now()), await botChains(deps.readBase, fetchImpl)) }, ...history, userMsg];
  const fresh: ChatMessage[] = [];
  const proposals: Proposal[] = [];
  const ctx = { user, readBase: deps.readBase, fetchImpl, proposals };
  let reply = "";

  try {
    for (let call = 1; call <= LIMITS.modelCallsPerTurn; call++) {
      const last = call === LIMITS.modelCallsPerTurn;
      let streamedText = false;
      const out = await chatCompletion(
        { apiKey, model: env.model, baseUrl: env.baseUrl, messages, tools, toolChoice: last ? "none" : "auto" },
        fetchImpl,
        deps.onEvent
          ? (t) => {
              streamedText = true;
              emit({ type: "delta", text: t });
            }
          : undefined,
      );
      await recordUsage(db, { userId: user.id, model: out.model, ...out.usage }, now());

      const calls = last ? undefined : out.message.tool_calls;
      const assistantMsg: ChatMessage = { role: "assistant", content: out.message.content, ...(calls ? { tool_calls: calls } : {}) };
      messages.push(assistantMsg);
      fresh.push(assistantMsg);
      if (!calls) {
        reply = out.message.content?.trim() ?? "";
        break;
      }
      // text the model wrote before deciding to use a tool is not the answer: clear it on screen
      if (streamedText) emit({ type: "reset" });
      for (const tc of calls) {
        emit({ type: "status", text: TOOL_STATUS[tc.function.name] ?? "Preparing the change" });
        const result = await runTool(ctx, tc.function.name, tc.function.arguments);
        const toolMsg: ChatMessage = { role: "tool", tool_call_id: tc.id, content: result };
        messages.push(toolMsg);
        fresh.push(toolMsg);
      }
      // the budget is checked between model calls too, so one long turn cannot run far past it
      const over = await budgetUsed(db, user, now());
      if (over) {
        reply = `I stopped here: ${over}.`;
        break;
      }
    }
  } catch (err) {
    await addMessages(db, conversation.id, user.id, [...fresh.map((m) => ({ kind: "chat" as const, role: m.role, body: m }))], now());
    if (err instanceof ModelError) throw new HttpError(err.kind === "timeout" ? 504 : 502, `the assistant could not answer: ${err.message}`);
    throw err;
  }
  if (!reply) reply = proposals.length ? "Please check the proposed change below." : "I could not produce an answer; please rephrase.";
  // the stored history ends with exactly one plain assistant reply carrying the text the user saw
  const tail = fresh.at(-1);
  if (tail?.role === "assistant" && !tail.tool_calls) tail.content = reply;
  else fresh.push({ role: "assistant", content: reply });

  let pending: PendingView | null = null;
  const events: { kind: "event"; role: string; body: unknown }[] = [];
  if (proposals.length > 0) {
    // R2 and the extra guardrail: several changes, or a reset, need a second confirmation
    const confirmsNeeded = proposals.length > 1 || proposals.some((p) => p.body.action === "reset") ? 2 : 1;
    const p = await createPending(
      db,
      { conversationId: conversation.id, userId: user.id, commands: proposals, reason: [...new Set(proposals.map((x) => x.reason))].join("; "), confirmsNeeded, ttlMs: LIMITS.pendingTtlMs },
      now(),
    );
    pending = { id: p.id, summaries: proposals.map((x) => x.summary), reason: p.reason, confirmsNeeded, confirms: 0, status: p.status, expiresAt: p.expiresAt };
    events.push({ kind: "event", role: "assistant", body: { type: "pending", pendingId: p.id } });
  }
  await addMessages(db, conversation.id, user.id, [...fresh.map((m) => ({ kind: "chat" as const, role: m.role, body: m })), ...events], now());
  return { conversationId: conversation.id, reply, pending };
}

/** The chains the bot reported in its latest cycle, for the prompt; null when unknown (the prompt then says so). */
async function botChains(readBase: string, fetchImpl: typeof fetch): Promise<{ chainId: number; name: string }[] | null> {
  try {
    const res = await fetchImpl(`${readBase}/api/control`, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const v = (await res.json()) as { applied?: { chains?: { chainId: number; name: string }[] } | null };
    return v.applied?.chains ?? null;
  } catch {
    return null;
  }
}

