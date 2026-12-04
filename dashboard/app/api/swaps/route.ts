import { listSwaps } from "@equitymesh/db";
import { z } from "zod";
import { chainName, txUrl } from "../../../lib/server/chains";
import { getDb } from "../../../lib/server/db";
import { limit, query, route, ticker, time } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({
  ticker: ticker.optional(),
  chainId: z.coerce.number().int().positive().optional(),
  trader: z.enum(["bot", "noise", "other"]).optional(),
  before: time.optional(),
  limit: limit.default(50),
});

/** Every swap on our pools (from the indexer), newest first: bot, noise trader and anyone else. */
export const GET = route(async (req) => {
  const page = await listSwaps(await getDb(), query(req, Query));
  return {
    ...page,
    items: page.items.map((s) => ({ ...s, chainName: chainName(s.chainId), explorerUrl: txUrl(s.chainId, s.txHash) })),
  };
});
