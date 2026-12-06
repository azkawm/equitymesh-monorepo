import { FALLBACK_USD_PER_TOKEN, LIMITS } from "./config";

// OpenRouter chat completions (OpenAI format), plain fetch, no SDK. With `onDelta` the answer is
// streamed (server-sent events) and each piece of text is passed on as it arrives; tool calls and
// the usage (usage.cost, USD credits, for the daily cap) are collected from the stream.

export type ChatMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ToolCall {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
}

export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ModelReply {
  message: { content: string | null; tool_calls?: ToolCall[] };
  model: string;
  usage: { promptTokens: number; completionTokens: number; costUsd: number; estimated: boolean };
}

export class ModelError extends Error {
  constructor(
    message: string,
    readonly kind: "config" | "http" | "timeout" | "bad_response",
  ) {
    super(message);
  }
}

const DEFAULT_BASE = "https://openrouter.ai/api/v1";

type RawUsage = { prompt_tokens?: number; completion_tokens?: number; cost?: number } | undefined;

export async function chatCompletion(
  opts: { apiKey: string; model: string; messages: ChatMessage[]; tools: ToolSpec[]; toolChoice?: "auto" | "none"; baseUrl?: string },
  fetchImpl: typeof fetch = fetch,
  onDelta?: (text: string) => void,
): Promise<ModelReply> {
  let res: Response;
  try {
    res = await fetchImpl(`${opts.baseUrl ?? DEFAULT_BASE}/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${opts.apiKey}`, "content-type": "application/json", "x-title": "EquityMesh operator assistant" },
      body: JSON.stringify({
        model: opts.model,
        messages: opts.messages,
        tools: opts.tools,
        tool_choice: opts.toolChoice ?? "auto",
        temperature: 0.2,
        max_tokens: LIMITS.maxOutputTokens,
        ...(onDelta ? { stream: true, stream_options: { include_usage: true } } : {}),
      }),
      signal: AbortSignal.timeout(LIMITS.requestTimeoutMs),
    });
  } catch (err) {
    throw networkError(err);
  }
  if (!res.ok) {
    const raw = await res.text().catch(() => "");
    // the provider's message, never our request (the key is in a header, not the body)
    let detail = "";
    try {
      detail = (JSON.parse(raw) as { error?: { message?: string } }).error?.message ?? "";
    } catch {
      // not JSON
    }
    throw new ModelError(`model provider answered ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`, "http");
  }
  const streamed = res.body && res.headers.get("content-type")?.includes("text/event-stream");
  return streamed ? readStream(res.body!, opts.model, onDelta) : readJson(await res.text(), opts.model);
}

function networkError(err: unknown): ModelError {
  const timeout = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
  return new ModelError(timeout ? "the model did not answer in time" : "could not reach the model provider", timeout ? "timeout" : "http");
}

function readJson(raw: string, model: string): ModelReply {
  let out: { model?: string; choices?: { message?: { content?: string | null; tool_calls?: ToolCall[] }; error?: { message?: string } }[]; usage?: RawUsage };
  try {
    out = JSON.parse(raw);
  } catch {
    throw new ModelError("the model provider sent a response that is not JSON", "bad_response");
  }
  const choice = out.choices?.[0];
  if (!choice?.message) throw new ModelError(choice?.error?.message ?? "the model provider sent no answer", "bad_response");
  return reply(choice.message.content ?? null, choice.message.tool_calls, out.model ?? model, out.usage);
}

type StreamChunk = {
  model?: string;
  usage?: RawUsage;
  error?: { message?: string };
  choices?: {
    delta?: { content?: string | null; tool_calls?: { index: number; id?: string; function?: { name?: string; arguments?: string } }[] };
    error?: { message?: string };
  }[];
};

/**
 * Server-sent events: "data: {chunk}" lines, ": comment" keep-alives, "data: [DONE]" at the end.
 * Text arrives in choices[0].delta.content; a tool call arrives in pieces under its index (id and
 * name first, then the arguments a few characters at a time); usage comes in the last chunk.
 */
async function readStream(body: ReadableStream<Uint8Array>, model: string, onDelta?: (text: string) => void): Promise<ModelReply> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buf = "";
  let content = "";
  let usedModel = model;
  let usage: RawUsage;
  const calls: ToolCall[] = [];

  const handle = (data: string) => {
    if (data === "[DONE]") return;
    let chunk: StreamChunk;
    try {
      chunk = JSON.parse(data);
    } catch {
      return; // a malformed line is skipped; the reply is checked as a whole below
    }
    const failure = chunk.error ?? chunk.choices?.[0]?.error;
    if (failure) throw new ModelError(failure.message ?? "the model provider failed mid-answer", "bad_response");
    if (chunk.model) usedModel = chunk.model;
    if (chunk.usage) usage = chunk.usage;
    const delta = chunk.choices?.[0]?.delta;
    if (delta?.content) {
      content += delta.content;
      onDelta?.(delta.content);
    }
    for (const t of delta?.tool_calls ?? []) {
      const c = (calls[t.index] ??= { id: "", type: "function", function: { name: "", arguments: "" } });
      if (t.id) c.id = t.id;
      if (t.function?.name) c.function.name += t.function.name;
      if (t.function?.arguments) c.function.arguments += t.function.arguments;
    }
  };

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).replace(/\r$/, "");
        buf = buf.slice(nl + 1);
        if (line.startsWith("data:")) handle(line.slice(5).trim());
      }
    }
    if (buf.startsWith("data:")) handle(buf.slice(5).trim());
  } catch (err) {
    if (err instanceof ModelError) throw err;
    throw networkError(err);
  }
  const toolCalls = calls.filter(Boolean);
  if (!content && toolCalls.length === 0) throw new ModelError("the model provider sent no answer", "bad_response");
  return reply(content || null, toolCalls, usedModel, usage);
}

function reply(content: string | null, toolCalls: ToolCall[] | undefined, model: string, usage: RawUsage): ModelReply {
  const promptTokens = usage?.prompt_tokens ?? 0;
  const completionTokens = usage?.completion_tokens ?? 0;
  const cost = usage?.cost;
  const known = typeof cost === "number" && Number.isFinite(cost) && cost >= 0;
  // unknown cost: count it high (config.ts) so the cap never under-counts; no token counts either: a flat 0.1 cent
  const tokens = promptTokens + completionTokens;
  const fallback = tokens > 0 ? tokens * FALLBACK_USD_PER_TOKEN : 0.001;
  return {
    message: { content, tool_calls: toolCalls?.length ? toolCalls : undefined },
    model,
    usage: { promptTokens, completionTokens, costUsd: known ? cost : fallback, estimated: !known },
  };
}
