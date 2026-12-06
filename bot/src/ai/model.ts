/**
 * Minimal OpenRouter (OpenAI format) chat completion for the bot's AI strategy. Plain fetch, no SDK.
 * The API key travels in a header only; error messages never contain it or our request.
 */

export class ModelError extends Error {
  constructor(
    message: string,
    readonly kind: "config" | "http" | "timeout" | "bad_response",
  ) {
    super(message);
    this.name = "ModelError";
  }
}

export interface ModelConfig {
  apiKey: string;
  model: string;
  /** OpenRouter's API base; another value only for local tests against a mock. */
  baseUrl?: string;
  timeoutMs: number;
}

export interface ModelReply {
  content: string;
  /** the model the provider says it used (may differ from the one asked for) */
  model: string;
  usage: { promptTokens: number; completionTokens: number; costUsd: number | null };
  latencyMs: number;
}

/** What the strategy needs from a model: system + user text in, JSON text out. Replaced by a fake in tests. */
export type CompleteFn = (system: string, user: string) => Promise<ModelReply>;

const DEFAULT_BASE = "https://openrouter.ai/api/v1";
const MAX_OUTPUT_TOKENS = 400;

export function openRouterComplete(cfg: ModelConfig, fetchImpl: typeof fetch = fetch): CompleteFn {
  return async (system, user) => {
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetchImpl(`${(cfg.baseUrl ?? DEFAULT_BASE).replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${cfg.apiKey}`, "content-type": "application/json", "x-title": "EquityMesh bot strategy" },
        body: JSON.stringify({
          model: cfg.model,
          messages: [
            { role: "system", content: system },
            { role: "user", content: user },
          ],
          temperature: 0,
          max_tokens: MAX_OUTPUT_TOKENS,
          response_format: { type: "json_object" },
        }),
        signal: AbortSignal.timeout(cfg.timeoutMs),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "";
      if (name === "TimeoutError" || name === "AbortError") throw new ModelError(`model call timed out after ${cfg.timeoutMs} ms`, "timeout");
      throw new ModelError(`model call failed: ${err instanceof Error ? err.message : "network error"}`.slice(0, 200), "http");
    }
    const raw = await res.text().catch(() => "");
    if (!res.ok) {
      let detail = "";
      try {
        detail = (JSON.parse(raw) as { error?: { message?: string } }).error?.message ?? "";
      } catch {
        // not JSON
      }
      throw new ModelError(`model provider answered ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`, "http");
    }
    let body: {
      model?: string;
      choices?: { message?: { content?: string | null } }[];
      usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
    };
    try {
      body = JSON.parse(raw);
    } catch {
      throw new ModelError("model provider returned a body that is not JSON", "bad_response");
    }
    const content = body.choices?.[0]?.message?.content;
    if (typeof content !== "string" || content.trim() === "") throw new ModelError("model returned no text", "bad_response");
    return {
      content,
      model: body.model ?? cfg.model,
      usage: {
        promptTokens: body.usage?.prompt_tokens ?? 0,
        completionTokens: body.usage?.completion_tokens ?? 0,
        costUsd: typeof body.usage?.cost === "number" ? body.usage.cost : null,
      },
      latencyMs: Date.now() - t0,
    };
  };
}
