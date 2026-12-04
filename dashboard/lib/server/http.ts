import { z } from "zod";

/** Error with an HTTP status, shown to the client as `{ "error": message }`. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "cache-control": "no-store" } });
}

/** Wraps a route handler: 400 for bad input, 404/... for HttpError, 500 (details logged, not sent) otherwise. */
export function route<A extends unknown[]>(fn: (req: Request, ...rest: A) => Promise<unknown>) {
  return async (req: Request, ...rest: A): Promise<Response> => {
    try {
      const out = await fn(req, ...rest);
      return out instanceof Response ? out : json(out);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      if (err instanceof z.ZodError) {
        const i = err.issues[0];
        return json({ error: `invalid ${i?.path.join(".") || "query"}: ${i?.message ?? "bad input"}` }, 400);
      }
      console.error(`[api] ${req.method} ${new URL(req.url).pathname}:`, err);
      return json({ error: "internal error" }, 500);
    }
  };
}

/** Parses the query string with a zod schema (unknown parameters are ignored). */
export function query<S extends z.ZodType>(req: Request, schema: S): z.infer<S> {
  const params = Object.fromEntries(new URL(req.url).searchParams.entries());
  return schema.parse(params);
}

// shared query-parameter schemas
export const ticker = z.string().regex(/^[A-Z0-9]{1,8}$/, "upper-case ticker, e.g. NVDA");
export const mode = z.enum(["LIVE", "DRY_RUN"]);
export const limit = z.coerce.number().int().min(1).max(500);
export const time = z.string().refine((v) => /^\d+$/.test(v) || !Number.isNaN(Date.parse(v)), "ISO time or unix ms");

const WINDOWS = { "1h": 3_600_000, "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;
export const windowParam = z.enum(["1h", "24h", "7d", "30d", "all"]);

/** "24h" -> window start in unix ms; "all" -> undefined. */
export function windowStart(w: z.infer<typeof windowParam>, now = Date.now()): number | undefined {
  return w === "all" ? undefined : now - WINDOWS[w];
}
