import { listTrades } from "@equitymesh/db";
import { z } from "zod";
import { chainName, txUrl } from "../../../lib/server/chains";
import { getDb } from "../../../lib/server/db";
import { limit, mode, query, route, ticker, time } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({ ticker: ticker.optional(), mode: mode.optional(), before: time.optional(), limit: limit.default(50) });

/** Cycles that sent (or simulated) swaps, with legs, estimated vs actual net and explorer links. */
export const GET = route(async (req) => {
  const page = await listTrades(await getDb(), query(req, Query));
  return {
    ...page,
    items: page.items.map((t) => ({
      ...t,
      legs: t.legs.map((l) => ({ ...l, chainName: chainName(l.chainId), explorerUrl: txUrl(l.chainId, l.txHash) })),
    })),
  };
});
