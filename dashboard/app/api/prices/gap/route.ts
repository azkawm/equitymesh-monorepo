import { getDb } from "../../../../lib/server/db";
import { query, route } from "../../../../lib/server/http";
import { loadPoolSeries, PoolSeriesQuery } from "../../../../lib/server/poolSeries";
import { gapSeries } from "../../../../lib/server/series";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Cross-chain pool price gap over time for one stock (sampled at each bucket end). */
export const GET = route(async (req) => {
  const q = query(req, PoolSeriesQuery);
  const s = await loadPoolSeries(await getDb(), q);
  return {
    ticker: q.ticker,
    interval: s.interval,
    from: new Date(s.from).toISOString(),
    to: new Date(s.to).toISOString(),
    items: gapSeries(s.points, s.before, s.from, s.to, s.intervalMs),
  };
});
