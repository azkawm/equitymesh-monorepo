// Settings for the chat assistant (docs/AI_SPEC.md). Secrets come from the server's environment
// (ops.env); nothing here is sent to the browser or the model.

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1017";

export const LIMITS = {
  /** whole team, per UTC day */
  dailyUsd: 0.5,
  messagesPerUserPerHour: 30,
  /** guests (not signed in, questions only): their own share of dailyUsd, and messages per address */
  guestDailyUsd: 0.2,
  guestMessagesPerAddressPerHour: 10,
  changesPerUserPerHour: 5,
  /** model calls in one chat turn (tool use loops) */
  modelCallsPerTurn: 5,
  maxOutputTokens: 700,
  /** earlier messages sent to the model with each turn */
  historyMessages: 24,
  maxUserMessageChars: 2000,
  /** a proposed change must be confirmed within this */
  pendingTtlMs: 10 * 60_000,
  /** R5: how long to wait for the bot to apply a change */
  verifyTimeoutMs: 20_000,
  requestTimeoutMs: 45_000,
  /** tool results are cut to this before they reach the model */
  toolResultChars: 6000,
} as const;

/**
 * Cost used when OpenRouter's response has no `usage.cost`: 1 USD per million tokens, well above the
 * DeepSeek Flash price, so a missing number makes the daily cap trip earlier, never later.
 */
export const FALLBACK_USD_PER_TOKEN = 1 / 1_000_000;

export interface AssistantEnv {
  apiKey: string | null;
  model: string;
  /** OpenRouter's API base; another value only for local tests against a mock */
  baseUrl?: string;
  controlToken: string | null;
}

export function assistantEnv(): AssistantEnv {
  const key = process.env.OPENROUTER_API_KEY?.trim();
  const control = process.env.CONTROL_TOKEN?.trim();
  return {
    apiKey: key ? key : null,
    model: process.env.OPENROUTER_MODEL?.trim() || DEFAULT_MODEL,
    baseUrl: process.env.OPENROUTER_BASE_URL?.trim().replace(/\/+$/, "") || undefined,
    // same rule as /api/control: shorter than 24 characters does not count as a token
    controlToken: control && control.length >= 24 ? control : null,
  };
}

/** Start of the current UTC day (the daily cap resets at 00:00 UTC). */
export const utcDayStart = (now = Date.now()) => now - (now % 86_400_000);
