import { getDb } from "../../../../lib/db";
import { query, route } from "../../../../lib/http";
import { chainName } from "../../../../lib/chains";
import { loadPoolSeries, PoolSeriesQuery } from "../../../../lib/poolSeries";
import { candles } from "../../../../lib/series";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Pool price candles (OHLC, 8 decimals) per chain for one stock, from the indexed swaps. */
export const GET = route(async (req) => {
  const q = query(req, PoolSeriesQuery);
  const s = await loadPoolSeries(await getDb(), q);
  return {
    ticker: q.ticker,
    interval: s.interval,
    from: new Date(s.from).toISOString(),
    to: new Date(s.to).toISOString(),
    chains: candles(s.points, s.before, s.from, s.to, s.intervalMs).map((c) => ({ ...c, name: chainName(c.chainId) })),
  };
});
