import { poolPricePoints, type Db, type PricePoint } from "@equitymesh/db";
import { z } from "zod";
import { HttpError, ticker, time, windowParam, windowStart } from "./http";
import { autoInterval, INTERVALS, MAX_BUCKETS, type Interval } from "./series";

/** Query shared by /api/prices/pools and /api/prices/gap. */
export const PoolSeriesQuery = z.object({
  ticker,
  window: windowParam.default("24h"),
  from: time.optional(),
  to: time.optional(),
  /** bucket size; default: picked so the range has at most ~300 buckets */
  interval: z.enum(Object.keys(INTERVALS) as [Interval, ...Interval[]]).optional(),
});

const ms = (v: string | undefined) => (v === undefined ? undefined : /^\d+$/.test(v) ? Number(v) : Date.parse(v));

export interface PoolSeriesData {
  from: number;
  to: number;
  interval: Interval;
  intervalMs: number;
  points: PricePoint[];
  before: PricePoint[];
}

/** Loads the pool price points for a query and resolves the time range and bucket size. */
export async function loadPoolSeries(db: Db, q: z.infer<typeof PoolSeriesQuery>, now = Date.now()): Promise<PoolSeriesData> {
  const to = ms(q.to) ?? now;
  let from = ms(q.from) ?? windowStart(q.window, now);
  const { points, before } = await poolPricePoints(db, { ticker: q.ticker, from: from ?? 0, to });
  // window=all: start at the first indexed price (pool creation)
  from ??= points.length ? points[0]!.t : to;
  if (from > to) throw new HttpError(400, "from is after to");
  const interval = q.interval ?? autoInterval(to - from);
  const intervalMs = INTERVALS[interval];
  if ((to - from) / intervalMs > MAX_BUCKETS) {
    throw new HttpError(400, `too many buckets: use a larger interval than ${interval} for this range (max ${MAX_BUCKETS})`);
  }
  return { from, to, interval, intervalMs, points, before };
}
