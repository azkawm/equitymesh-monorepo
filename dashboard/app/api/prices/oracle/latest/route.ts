import { latestOraclePrices } from "@equitymesh/db";
import { z } from "zod";
import { getDb } from "../../../../../lib/server/db";
import { query, route } from "../../../../../lib/server/http";
import { chainName } from "../../../../../lib/server/chains";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({
  kind: z.enum(["mock-stock", "mock-eth", "feed"]).default("feed"),
});

/**
 * The newest update of every on-chain oracle, with its age. An oracle older than ORACLE_STALE_SEC
 * (default 3600 s, the PriceOracle's maxPriceAge) is stale: the bot's pools stop trusting it.
 * Age runs from observedAt (when the feed saw the price), else the block time of the update.
 */
export const GET = route(async (req) => {
  const q = query(req, Query);
  const staleSec = Number(process.env.ORACLE_STALE_SEC ?? 3600);
  const now = Date.now();
  const items = (await latestOraclePrices(await getDb(), q)).map((o) => {
    const ageSec = Math.max(0, Math.round((now - Date.parse(o.observedAt ?? o.time)) / 1000));
    return { ...o, chainName: chainName(o.chainId), ageSec, stale: ageSec > staleSec };
  });
  return { kind: q.kind, staleAfterSec: staleSec, items };
});
