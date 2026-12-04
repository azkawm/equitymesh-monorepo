import { referencePrices } from "@equitymesh/db";
import { z } from "zod";
import { getDb } from "../../../../lib/server/db";
import { limit, query, route, ticker, time } from "../../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ ticker, from: time.optional(), to: time.optional(), limit: limit.default(500) });

/** Reference price history for one stock (price API observations the bot used), oldest first. */
export const GET = route(async (req) => {
  const q = query(req, Query);
  return { ticker: q.ticker, items: await referencePrices(await getDb(), q) };
});
