import { getMetrics } from "@equitymesh/db";
import { z } from "zod";
import { getDb } from "../../../lib/server/db";
import { mode, query, route, ticker, windowParam, windowStart } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ window: windowParam.default("24h"), ticker: ticker.optional(), mode: mode.optional() });

/** Dashboard metrics (docs/BOT_SPEC.md section 2.4) over a time window. */
export const GET = route(async (req) => {
  const q = query(req, Query);
  const metrics = await getMetrics(await getDb(), { since: windowStart(q.window), ticker: q.ticker, mode: q.mode });
  return { window: q.window, ...metrics };
});
