import { ArrowRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { CycleTable } from "@/components/cycles/cycle-table";
import { BarList, toRows } from "@/components/ui/bar-list";
import { Metric } from "@/components/ui/metric";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { SectionError } from "@/components/ui/section-error";
import { WindowPicker } from "@/components/ui/window-picker";
import { api, isWindow, settle } from "@/lib/api/client";
import { needsAttention } from "@/lib/attention";
import { bps, dateTimeUtc, ms, usdt } from "@/lib/format";

type Search = Promise<Record<string, string | string[] | undefined>>;

// Overview answers one question first: does anything need the operator right now? Then what
// the bot did in the chosen window (/api/metrics), then its latest cycles.
export default async function OverviewPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const w = typeof sp.window === "string" && isWindow(sp.window) ? sp.window : "24h";

  const [health, status, indexer, markets, partial, metrics, latest, oracles] = await Promise.all([
    settle(api.health()),
    settle(api.status()),
    settle(api.indexer()),
    settle(api.markets()),
    settle(api.cycles({ outcome: "PARTIAL", limit: 1 })),
    settle(api.metrics({ window: w })),
    settle(api.cycles({ limit: 6 })),
    settle(api.oracleLatest()),
  ]);

  const attention = needsAttention({
    health: health.ok ? health.data : null,
    status: status.ok ? status.data : null,
    indexer: indexer.ok ? indexer.data : null,
    markets: markets.ok ? markets.data : null,
    oracles: oracles.ok ? oracles.data : null,
    partial: partial.ok ? (partial.data.items[0] ?? null) : null,
  });
  const apiDown = !health.ok && !status.ok;

  return (
    <div className="space-y-10">
      <PageHeader title="Overview" aside={<WindowPicker value={w} href={(x) => (x === "24h" ? "/" : `/?window=${x}`)} />}>
        <p>
          {status.ok
            ? `${status.data.cycleCount.toLocaleString("en-US")} cycles logged${status.data.firstCycleAt ? ` since ${dateTimeUtc(status.data.firstCycleAt)}` : ""}. Start with anything below that needs a decision.`
            : "Start with anything below that needs a decision."}
        </p>
      </PageHeader>

      <section aria-labelledby="attention-title">
        <h2 id="attention-title" className="sr-only">
          Needs attention
        </h2>
        {apiDown ? (
          <div className="rounded-md border border-danger/60 bg-surface">
            <SectionError what="the bot's status" error={health.ok ? "" : health.error} />
          </div>
        ) : attention.length === 0 ? (
          <p className="rounded-md border border-border bg-surface px-5 py-4 text-sm text-muted">
            Nothing needs you. The bot is running, the breaker is closed, no position is one-sided and every data feed is current.
          </p>
        ) : (
          <ul className="bracketed divide-y divide-border rounded-md border border-warning/60 bg-surface">
            {attention.map((a) => (
              <li key={a.title} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                <div className="flex gap-3">
                  <TriangleAlert aria-hidden="true" size={18} className={`mt-0.5 shrink-0 ${a.level === "danger" ? "text-danger" : "text-warning"}`} />
                  <div>
                    <p className="font-medium text-text">{a.title}</p>
                    <p className="mt-1 text-sm text-muted">{a.detail}</p>
                  </div>
                </div>
                {a.cycleId ? (
                  <Link
                    href={`/cycles/${a.cycleId}`}
                    className="press inline-flex min-h-11 items-center gap-1.5 rounded-[4px] border border-border-strong px-3.5 text-sm hover:border-text"
                  >
                    Open Cycle
                    <ArrowRight aria-hidden="true" size={15} />
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {!metrics.ok ? (
        <Panel title="Activity">
          <SectionError what="metrics" error={metrics.error} />
        </Panel>
      ) : (
        <>
          <div className="grid gap-6 lg:grid-cols-2">
            <Panel title="What the Bot Did" meta={<span className="font-mono text-xs text-muted tabular">{metrics.data.cycles.toLocaleString("en-US")} cycles</span>}>
              <div className="space-y-6 p-5">
                <div>
                  <p className="mb-3 font-mono text-xs text-muted">Outcomes</p>
                  <BarList rows={toRows(metrics.data.byOutcome)} total={metrics.data.cycles} empty="No cycles in this window." />
                </div>
                <div>
                  <p className="mb-3 font-mono text-xs text-muted">Why There Was No Trade</p>
                  <BarList
                    rows={toRows(metrics.data.noActionByReason)}
                    total={Object.values(metrics.data.noActionByReason).reduce((a, b) => a + b, 0)}
                    empty="Every cycle in this window acted."
                  />
                </div>
              </div>
            </Panel>

            <div className="space-y-6">
              <Panel title="Decisions" meta={<span className="font-mono text-xs text-muted tabular">{metrics.data.opportunities} opportunities</span>}>
                <div className="grid gap-6 p-5 sm:grid-cols-[11rem_1fr]">
                  <dl>
                    <Metric label="Opportunities" value={String(metrics.data.opportunities)} />
                    <Metric label="Approved" value={String(metrics.data.approved)} tone={metrics.data.approved ? "success" : "default"} />
                    <Metric label="Rejected" value={String(metrics.data.rejected)} tone={metrics.data.rejected ? "danger" : "default"} />
                  </dl>
                  <div>
                    <p className="mb-3 font-mono text-xs text-muted">Rejections by Reason</p>
                    <BarList rows={toRows(metrics.data.rejectionsByReason)} total={metrics.data.rejected} empty="No rejections in this window." />
                  </div>
                </div>
              </Panel>

              <Panel title="Execution" meta={<span className="font-mono text-xs text-muted tabular">{metrics.data.execution.attempted} live attempts</span>}>
                {/* two inner columns only from xl: below that a column is too narrow for label, value and hint */}
                <dl className="grid gap-x-8 p-5 xl:grid-cols-2">
                  <div>
                    <Metric
                      label="Success rate"
                      value={metrics.data.execution.successRate === null ? "n/a" : `${Math.round(metrics.data.execution.successRate * 100)}%`}
                      hint={`${metrics.data.execution.executed} executed · ${metrics.data.execution.partial} partial · ${metrics.data.execution.failed} failed`}
                    />
                    <Metric label="Dry-run simulations" value={String(metrics.data.execution.simulated)} />
                    <Metric label="Gap before → after" value={`${bps(metrics.data.gap.avgBeforeBps)} → ${bps(metrics.data.gap.avgAfterBps)}`} hint="average, executed trades" />
                  </div>
                  <div>
                    <Metric label="Estimated net" value={usdt(metrics.data.pnl.estimatedNet, true)} hint={`${metrics.data.pnl.trades} live trades`} />
                    <Metric
                      label="Realized net"
                      value={usdt(metrics.data.pnl.actualNet, true)}
                      tone={BigInt(metrics.data.pnl.actualNet) < 0n ? "danger" : metrics.data.pnl.trades ? "success" : "default"}
                      emphasis
                    />
                    <Metric label="Decision time" value={ms(metrics.data.latency.avgDecisionMs)} hint={`max ${ms(metrics.data.latency.maxDecisionMs)}`} />
                  </div>
                </dl>
              </Panel>
            </div>
          </div>

          <Panel title="Per Stock">
            {/* phones: one tappable row per stock instead of a six-column scroller */}
            <ul aria-label="Per stock in this window" className="sm:hidden">
              {metrics.data.perStock.map((p) => (
                <li key={p.ticker} className="border-b border-border last:border-b-0">
                  <Link href={`/markets?ticker=${p.ticker}`} className="block px-4 py-3 hover:bg-surface-raised">
                    <span className="flex items-center justify-between gap-3 whitespace-nowrap font-mono">
                      <span className="text-primary">{p.ticker}</span>
                      <span className="text-sm tabular">{usdt(p.actualNet, true)}</span>
                    </span>
                    <span className="mt-1 flex flex-wrap gap-x-3 font-mono text-xs text-muted tabular">
                      <span>{p.evaluations.toLocaleString("en-US")} evaluations</span>
                      <span>{p.opportunities} opportunities</span>
                      <span>{p.trades} trades</span>
                      <span>last gap {bps(p.lastGapBps)}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full min-w-[36rem] text-left text-sm">
                <caption className="sr-only">Evaluations, opportunities, trades and realized net per stock in this window</caption>
                <thead>
                  <tr className="border-b border-border font-mono text-xs text-muted">
                    <th scope="col" className="px-4 py-2.5 font-normal">Stock</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Evaluations</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Opportunities</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Trades</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Realized Net</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Last Gap</th>
                  </tr>
                </thead>
                <tbody>
                  {metrics.data.perStock.map((p) => (
                    <tr key={p.ticker} className="border-b border-border last:border-b-0">
                      <th scope="row" className="px-4 py-2.5 font-normal">
                        <Link href={`/markets?ticker=${p.ticker}`} className="-my-2.5 inline-flex min-h-11 min-w-11 items-center font-mono text-primary underline-offset-4 hover:underline">
                          {p.ticker}
                        </Link>
                      </th>
                      <td className="px-4 py-2.5 text-right font-mono tabular">{p.evaluations.toLocaleString("en-US")}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular">{p.opportunities}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular">{p.trades}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular">{usdt(p.actualNet, true)}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular">{bps(p.lastGapBps)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>
        </>
      )}

      <Panel
        title="Latest Cycles"
        meta={
          <Link href="/cycles" className="-my-2 inline-flex min-h-11 items-center gap-1 font-mono text-xs text-primary underline-offset-4 hover:underline">
            All cycles
            <ArrowRight aria-hidden="true" size={13} />
          </Link>
        }
      >
        {!latest.ok ? (
          <SectionError what="the latest cycles" error={latest.error} />
        ) : latest.data.items.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted">No cycles yet. They appear here as the bot logs them, one every 15 s.</p>
        ) : (
          <CycleTable cycles={latest.data.items} caption="Six most recent cycles" />
        )}
      </Panel>
    </div>
  );
}
