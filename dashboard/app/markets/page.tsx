import { ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { GapLegend, GapPanel } from "@/components/charts/gap-chart";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { gapHistory, latestMarkets } from "@/lib/data";
import { addressUrl, deployments, tickers } from "@/lib/deployments";
import { bps, priceE8, shortHex } from "@/lib/format";

export const metadata: Metadata = { title: "Markets" };

// Stock × chain grid: the operator scans a row to see where a stock trades rich or
// cheap against its reference. The richest and cheapest live venue are marked.
// Round-trip LP fee: 0.30% on each pool (lpFee 3000 in every deployment file). The
// first live trade closed its gap to exactly this level (docs/ARCHITECTURE.md §3.5).
const FEE_FLOOR_BPS = (deployments[0].lpFee / 10_000) * 2 * 100;

const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);

export default async function MarketsPage() {
  const [markets, history] = await Promise.all([latestMarkets(), gapHistory()]);
  const quoteSymbol = deployments[0].quoteSymbol;
  const times = history.flatMap((s) => s.points.map((p) => p.t));
  const span: [number, number] | null = times.length ? [Math.min(...times), Math.max(...times)] : null;
  const events = history
    .flatMap((s) => s.points.filter((p) => p.event).map((p) => ({ ...p, ticker: s.ticker })))
    .sort((a, b) => a.t - b.t);

  return (
    <div className="space-y-8">
      <PageHeader title="Markets">
        <p>
          Latest snapshot per stock across the three testnets. Prices are {quoteSymbol} per stock token; the gap is between the richest and
          cheapest live venue.
        </p>
      </PageHeader>

      <Panel
        title="Gap Over Time"
        meta={<span className="font-mono text-xs text-muted tabular">{span ? `${hhmm(span[0])} to ${hhmm(span[1])} UTC · one point per cycle` : "no cycles"}</span>}
      >
        {!span ? (
          <p className="px-5 py-8 text-sm text-muted">No cycles yet. Each cycle adds one point per stock.</p>
        ) : (
          <div className="space-y-6 p-5">
            <GapLegend floorBps={FEE_FLOOR_BPS} />
            <div className="grid gap-x-8 gap-y-8 md:grid-cols-2">
              {history.map((s) => (
                <GapPanel key={s.ticker} series={s} floorBps={FEE_FLOOR_BPS} domain={span} />
              ))}
            </div>
            <p className="text-xs text-muted">
              Shared scale, capped at 2.5%: a higher gap pins to the top edge with its value printed. A break in a line is a cycle where the price API
              failed. Select a marker to open its cycle.
            </p>

            {/* table view: every number the chart encodes, without hover */}
            <details className="group rounded-[4px] border border-border">
              <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm text-primary marker:content-none">
                <span className="mr-2 inline-block transition-transform group-open:rotate-90" aria-hidden="true">
                  ›
                </span>
                Show as a Table
              </summary>
              <div className="overflow-x-auto border-t border-border">
                <table className="w-full min-w-[34rem] text-left text-sm">
                  <caption className="sr-only">Gap summary per stock</caption>
                  <thead>
                    <tr className="border-b border-border font-mono text-xs text-muted">
                      <th scope="col" className="px-4 py-2.5 font-normal">Stock</th>
                      <th scope="col" className="px-4 py-2.5 text-right font-normal">Latest</th>
                      <th scope="col" className="px-4 py-2.5 text-right font-normal">Median</th>
                      <th scope="col" className="px-4 py-2.5 text-right font-normal">Max</th>
                      <th scope="col" className="px-4 py-2.5 text-right font-normal">At or Above Fees</th>
                    </tr>
                  </thead>
                  <tbody>
                    {history.map((s) => {
                      const g = s.points.flatMap((p) => (p.gapBps === null ? [] : [p.gapBps]));
                      const sorted = [...g].sort((a, b) => a - b);
                      return (
                        <tr key={s.ticker} className="border-b border-border last:border-b-0">
                          <th scope="row" className="px-4 py-2.5 font-mono font-normal">{s.ticker}</th>
                          <td className="px-4 py-2.5 text-right font-mono tabular">{bps(g.at(-1) ?? null)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular">{bps(sorted[Math.floor(sorted.length / 2)] ?? null)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular">{bps(sorted.at(-1) ?? null)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular">
                            {g.filter((v) => v >= FEE_FLOOR_BPS).length} of {g.length}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <table className="w-full min-w-[34rem] border-t border-border text-left text-sm">
                  <caption className="sr-only">Cycles that acted on a stock</caption>
                  <thead>
                    <tr className="border-b border-border font-mono text-xs text-muted">
                      <th scope="col" className="px-4 py-2.5 font-normal">Time</th>
                      <th scope="col" className="px-4 py-2.5 font-normal">Stock</th>
                      <th scope="col" className="px-4 py-2.5 font-normal">Event</th>
                      <th scope="col" className="px-4 py-2.5 text-right font-normal">Gap</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((e) => (
                      <tr key={e.cycleId} className="border-b border-border last:border-b-0">
                        <td className="px-4 py-2.5 font-mono text-xs tabular">
                          <Link href={`/cycles/${e.cycleId}`} className="-my-2.5 inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline">
                            {new Date(e.t).toISOString().slice(11, 19)} UTC
                          </Link>
                        </td>
                        <td className="px-4 py-2.5 font-mono">{e.ticker}</td>
                        <td className="px-4 py-2.5">
                          {{ EXECUTED: "Executed", SIMULATED: "Simulated (dry run)", REJECTED: "Rejected", PARTIAL: "Partial" }[e.event!]}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular">{bps(e.gapBps)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </details>
          </div>
        )}
      </Panel>

      <Panel title="Prices by Venue" meta={<span className="font-mono text-xs text-muted">{markets.length} of {tickers.length} stocks seen</span>}>
        {markets.length === 0 ? (
          <p className="px-5 py-8 text-sm text-muted">No market snapshot yet. The first cycle writes one.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[52rem] text-left text-sm">
              <caption className="sr-only">Mid price and deviation from reference for each stock on each chain</caption>
              <thead>
                <tr className="border-b border-border font-mono text-xs text-muted">
                  <th scope="col" className="px-4 py-2.5 font-normal">Stock</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-normal">Reference</th>
                  {deployments.map((d) => (
                    <th key={d.chainId} scope="col" className="px-4 py-2.5 text-right font-normal">
                      {d.chainName}
                    </th>
                  ))}
                  <th scope="col" className="px-4 py-2.5 text-right font-normal">Gap</th>
                </tr>
              </thead>
              <tbody>
                {markets.map((m) => {
                  const live = m.venues.filter((v) => !v.hook.paused);
                  const prices = live.map((v) => BigInt(v.midPriceE8));
                  const hi = prices.length ? prices.reduce((a, b) => (b > a ? b : a)) : null;
                  const lo = prices.length ? prices.reduce((a, b) => (b < a ? b : a)) : null;
                  return (
                    <tr key={m.ticker} className="border-b border-border last:border-b-0">
                      <th scope="row" className="px-4 py-3 font-mono font-medium">
                        {m.ticker}
                        {m.oracle && m.oracle.ageSec > 600 ? <span className="ml-2 text-xs font-normal text-warning">stale ref</span> : null}
                      </th>
                      <td className="px-4 py-3 text-right font-mono tabular text-muted">{priceE8(m.oracle?.stockPriceE8 ?? null)}</td>
                      {deployments.map((d) => {
                        const v = m.venues.find((x) => x.chainId === d.chainId);
                        if (!v) return <td key={d.chainId} className="px-4 py-3 text-right text-muted">n/a</td>;
                        const p = BigInt(v.midPriceE8);
                        const mark = v.hook.paused ? null : p === hi ? "rich" : p === lo ? "cheap" : null;
                        return (
                          <td key={d.chainId} className="px-4 py-3 text-right font-mono tabular">
                            <span className="text-text">{priceE8(v.midPriceE8)}</span>
                            <span className="block text-xs text-muted">
                              {bps(v.deviationBps)}
                              {mark ? <span className={mark === "rich" ? "ml-1.5 text-signal" : "ml-1.5 text-primary"}>{mark}</span> : null}
                              {v.hook.paused ? <span className="ml-1.5 text-warning">paused</span> : null}
                            </span>
                          </td>
                        );
                      })}
                      <td className="px-4 py-3 text-right font-mono tabular">{bps(m.gapBps)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <div className="grid gap-6 lg:grid-cols-3">
        {deployments.map((d) => (
          <Panel key={d.chainId} title={d.chainName} meta={<span className="font-mono text-xs text-muted">chain {d.chainId}</span>}>
            <dl className="divide-y divide-border px-5 text-sm">
              {[
                { k: "Hook", v: d.hook },
                { k: "Router", v: d.router },
                { k: "Pool Manager", v: d.poolManager },
                { k: `${d.quoteSymbol}`, v: d.quoteToken },
              ].map((row) => {
                const href = addressUrl(d.chainId, row.v);
                return (
                  <div key={row.k} className="flex items-center justify-between gap-3 py-2">
                    <dt className="text-muted">{row.k}</dt>
                    <dd className="font-mono text-xs">
                      {href ? (
                        <a href={href} className="inline-flex min-h-9 items-center gap-1 text-primary underline-offset-4 hover:underline" title={row.v}>
                          {shortHex(row.v)}
                          <ArrowUpRight aria-hidden="true" size={12} />
                        </a>
                      ) : (
                        shortHex(row.v)
                      )}
                    </dd>
                  </div>
                );
              })}
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-muted">LP Fee</dt>
                <dd className="font-mono text-xs">{(d.lpFee / 10_000).toFixed(2)}%</dd>
              </div>
            </dl>
            <p className="border-t border-border px-5 py-3 font-mono text-xs text-muted">Source: contracts/deployments/{d.chainId}.json</p>
          </Panel>
        ))}
      </div>
    </div>
  );
}
