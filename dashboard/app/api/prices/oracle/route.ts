import { oraclePriceHistory } from "@equitymesh/db";
import { z } from "zod";
import { getDb } from "../../../../lib/server/db";
import { limit, query, route, time } from "../../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({
  /** stock ticker, or ETH for the ETH/USD oracle */
  ticker: z.string().regex(/^[A-Z0-9]{1,8}$/, "upper-case ticker, e.g. NVDA or ETH"),
  chainId: z.coerce.number().int().positive().optional(),
  kind: z.enum(["mock-stock", "mock-eth", "feed"]).optional(),
  from: time.optional(),
  to: time.optional(),
  limit: limit.default(500),
});

/** On-chain oracle updates (our MockOracles and the team price feed's PriceOracle), oldest first. */
export const GET = route(async (req) => {
  const q = query(req, Query);
  return { ticker: q.ticker, items: await oraclePriceHistory(await getDb(), q) };
});
