import type { PricePoint } from "@equitymesh/db";

/**
 * Pool price series from the indexer's price points (pool inits + the price after every swap).
 * A pool price is a step function: it holds until the next swap. Candles and gap samples carry
 * the last price forward through quiet buckets, so charts have no holes.
 */

export const INTERVALS = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 } as const;
export type Interval = keyof typeof INTERVALS;
export const MAX_BUCKETS = 2_000;

/** Smallest interval that keeps the range within `target` buckets. */
export function autoInterval(spanMs: number, target = 300): Interval {
  for (const [k, ms] of Object.entries(INTERVALS) as [Interval, number][]) if (spanMs / ms <= target) return k;
  return "1d";
}

export interface Candle {
  /** bucket start, ISO */
  t: string;
  open: string;
  high: string;
  low: string;
  close: string;
  /** swaps in this bucket (0 = price carried forward) */
  swaps: number;
}

export interface ChainCandles {
  chainId: number;
  candles: Candle[];
}

const max = (a: bigint, b: bigint) => (a > b ? a : b);
const min = (a: bigint, b: bigint) => (a < b ? a : b);

function byChain(points: PricePoint[]): Map<number, PricePoint[]> {
  const m = new Map<number, PricePoint[]>();
  for (const p of points) m.set(p.chainId, [...(m.get(p.chainId) ?? []), p]);
  return m;
}

/** Bucket starts covering [from, to], aligned to the interval. */
export function bucketStarts(from: number, to: number, intervalMs: number): number[] {
  const first = Math.floor(from / intervalMs) * intervalMs;
  const out: number[] = [];
  for (let t = first; t <= to; t += intervalMs) out.push(t);
  return out;
}

/**
 * OHLC per chain and bucket. `before` = each chain's last price before `from` (the opening level).
 * Buckets before a chain's first known price are left out.
 */
export function candles(points: PricePoint[], before: PricePoint[], from: number, to: number, intervalMs: number): ChainCandles[] {
  const starts = bucketStarts(from, to, intervalMs);
  const grouped = byChain(points);
  const chainIds = [...new Set([...before.map((p) => p.chainId), ...grouped.keys()])].sort((a, b) => a - b);
  return chainIds.map((chainId) => {
    let last: bigint | null = before.find((p) => p.chainId === chainId)?.priceE8 ?? null;
    const pts = grouped.get(chainId) ?? [];
    let i = 0;
    const out: Candle[] = [];
    for (const start of starts) {
      const end = start + intervalMs;
      let open = last;
      let high = last;
      let low = last;
      let n = 0;
      while (i < pts.length && pts[i]!.t < end) {
        const p = pts[i++]!.priceE8;
        if (open === null) open = high = low = p;
        high = max(high!, p);
        low = min(low!, p);
        last = p;
        if (pts[i - 1]!.kind === "swap") n++;
      }
      if (open === null || last === null) continue;
      out.push({ t: new Date(start).toISOString(), open: open.toString(), high: high!.toString(), low: low!.toString(), close: last.toString(), swaps: n });
    }
    return { chainId, candles: out };
  });
}

export interface GapSample {
  /** bucket end, ISO */
  t: string;
  gapBps: number;
  cheapestChainId: number;
  richestChainId: number;
  /** pool price per chain at t (8 decimals) */
  prices: Record<string, string>;
}

/**
 * Cross-chain gap at the end of each bucket: (richest - cheapest) / cheapest in bps, from the
 * last pool price of every chain. Samples need at least two chains with a price.
 */
export function gapSeries(points: PricePoint[], before: PricePoint[], from: number, to: number, intervalMs: number): GapSample[] {
  const lastPrice = new Map<number, bigint>(before.map((p) => [p.chainId, p.priceE8]));
  const sorted = [...points].sort((a, b) => a.t - b.t);
  let i = 0;
  const out: GapSample[] = [];
  for (const start of bucketStarts(from, to, intervalMs)) {
    const end = Math.min(start + intervalMs, to + 1);
    while (i < sorted.length && sorted[i]!.t < end) {
      const p = sorted[i++]!;
      lastPrice.set(p.chainId, p.priceE8);
    }
    if (lastPrice.size < 2) continue;
    const entries = [...lastPrice].sort(([a], [b]) => a - b);
    let cheap = entries[0]!;
    let rich = entries[0]!;
    for (const e of entries) {
      if (e[1] < cheap[1]) cheap = e;
      if (e[1] > rich[1]) rich = e;
    }
    out.push({
      t: new Date(end).toISOString(),
      gapBps: Number(((rich[1] - cheap[1]) * 10_000n) / cheap[1]),
      cheapestChainId: cheap[0],
      richestChainId: rich[0],
      prices: Object.fromEntries(entries.map(([c, p]) => [String(c), p.toString()])),
    });
  }
  return out;
}
