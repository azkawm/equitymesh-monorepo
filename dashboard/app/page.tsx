import { ArrowRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { CycleTable } from "@/components/cycles/cycle-table";
import { ActivityTape } from "@/components/live/activity-tape";
import { ControlPanel } from "@/components/live/control-panel";
import { Kpi } from "@/components/live/kpi";
import { NetBars } from "@/components/live/net-bars";
import { MeshHero } from "@/components/live/mesh-hero";
import { RollingNumber } from "@/components/live/rolling-number";
import { BarList, toRows } from "@/components/ui/bar-list";
import { Metric } from "@/components/ui/metric";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { SectionError } from "@/components/ui/section-error";
import { WindowPicker } from "@/components/ui/window-picker";
import { api, isWindow, settle } from "@/lib/api/client";
import { needsAttention } from "@/lib/attention";
import { bps, dateTimeUtc, ms, rate, usdt } from "@/lib/format";
import { buildMeshStocks, buildTape } from "@/lib/mesh";

type Search = Promise<Record<string, string | string[] | undefined>>;

const OUTCOME_TONE: Record<string, string> = {
  EXECUTED: "bg-success",
  SIMULATED: "bg-success/60",
  REJECTED: "bg-danger/80",
  PARTIAL: "bg-warning",
  FAILED: "bg-danger",
  TIMEOUT: "bg-warning",
  HALTED: "bg-warning",
  NO_ACTION: "bg-border-strong/70",
  WAIT: "bg-border-strong/70",
  SKIPPED: "bg-border-strong/70",
};

// Overview answers one question first: does anything need the operator right now? Then the result
// in the chosen window, the live picture (every stock across its chains, and what just happened
// on-chain), what the bot decided (/api/metrics), and its latest cycles.
export default async function OverviewPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const w = typeof sp.window === "string" && isWindow(sp.window) ? sp.window : "24h";

  const [health, status, indexer, markets, partial, metrics, latest, oracles, trades, swaps, control, fleet] = await Promise.all([
    settle(api.health()),
    settle(api.status()),
    settle(api.indexer()),
    settle(api.markets()),
    settle(api.cycles({ outcome: "PARTIAL", limit: 1 })),
    settle(api.metrics({ window: w })),
    settle(api.cycles({ limit: 6 })),
    settle(api.oracleLatest()),
    settle(api.trades({ limit: 60 })),
    settle(api.swaps({ limit: 8 })),
    settle(api.control()),
    settle(api.agents()),
  ]);
  const tradeItems = trades.ok ? trades.data.items : [];
  // the latest live trades, oldest first, for the bars under the headline number
  const recentTrades = tradeItems
    .filter((t) => t.mode === "LIVE" && t.outcome === "EXECUTED" && t.actualNet !== null)
    .slice(0, 24)
    .map((t) => ({ cycleId: t.cycleId, ticker: t.ticker, at: t.startedAt, net: t.actualNet! }))
    .reverse();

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

      {metrics.ok ? (
        <section aria-labelledby="result-title">
          <h2 id="result-title" className="sr-only">
            Result in this window
          </h2>
          <dl className="grid gap-4 sm:grid-cols-3">
            <Kpi
              label="Realized net"
              hint={`${metrics.data.pnl.trades} live trade${metrics.data.pnl.trades === 1 ? "" : "s"} · ${w === "all" ? "all time" : `last ${w}`}`}
              tone={BigInt(metrics.data.pnl.actualNet) < 0n ? "danger" : metrics.data.pnl.trades ? "success" : "default"}
              lead
              aside={<NetBars trades={recentTrades} />}
            >
              {/* truncated to cents like every other amount on the page, never rounded up */}
              <RollingNumber value={Number(BigInt(metrics.data.pnl.actualNet) / 10_000n) / 100} decimals={2} signed />
              <span className="ml-2 text-base font-normal text-muted">mUSDT</span>
            </Kpi>
            <Kpi
              label="Trades executed"
              hint={
                metrics.data.execution.successRate === null
                  ? "no live attempts yet"
                  : `${rate(metrics.data.execution.successRate)} success · ${metrics.data.execution.partial} partial · ${metrics.data.execution.failed} failed`
              }
            >
              <RollingNumber value={metrics.data.execution.executed} />
            </Kpi>
            <Kpi label="Gap closed" hint="average, before → after a trade">
              {metrics.data.gap.avgBeforeBps === null || metrics.data.gap.avgAfterBps === null ? (
                <span className="text-muted">n/a</span>
              ) : (
                <>
                  <RollingNumber value={metrics.data.gap.avgBeforeBps / 100} decimals={2} suffix="%" />
                  <span aria-hidden="true" className="mx-1.5 text-muted">
                    →
                  </span>
                  <span className="sr-only"> to </span>
                  <RollingNumber value={metrics.data.gap.avgAfterBps / 100} decimals={2} suffix="%" className="text-success" />
                </>
              )}
            </Kpi>
            <Kpi label="Opportunities" hint={`${metrics.data.approved} approved · ${metrics.data.rejected} rejected`}>
              <RollingNumber value={metrics.data.opportunities} />
            </Kpi>
          </dl>
        </section>
      ) : null}

      <section aria-labelledby="mesh-title" className="space-y-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 id="mesh-title" className="text-xl font-semibold">
            Live Mesh
          </h2>
          <p className="text-sm text-muted">Each dot is one chain&apos;s pool price, placed against the reference. The gap is cheapest pool vs richest pool: when it is wider than the fees, the bot buys low and sells high.</p>
        </div>
        {!markets.ok ? (
          <div className="rounded-md border border-border bg-surface">
            <SectionError what="the markets" error={markets.error} />
          </div>
        ) : markets.data.length === 0 ? (
          <p className="rounded-md border border-border bg-surface px-5 py-6 text-sm text-muted">No market data yet: the bot writes it with its first cycle.</p>
        ) : (
          <MeshHero stocks={buildMeshStocks(markets.data, tradeItems)} simulated={status.ok && status.data.priceSource?.provider === "simulation"} />
        )}
      </section>

      {/* what an operator or a chat AI changed, and what the bot does with it; hidden if that part fails */}
      {control.ok ? <ControlPanel control={control.data} /> : null}

      {!metrics.ok ? (
        <Panel title="Activity">
          <SectionError what="metrics" error={metrics.error} />
        </Panel>
      ) : (
        <>
          <div className="grid gap-6 lg:grid-cols-2">
            <div className="min-w-0 space-y-6">
              <Panel title="On-Chain, Just Now" meta={<span className="font-mono text-xs text-muted">noise pushes and the bot&apos;s answers</span>}>
                {!swaps.ok ? <SectionError what="the latest swaps" error={swaps.error} /> : <ActivityTape items={buildTape(swaps.data.items, undefined, fleet.ok ? fleet.data.names : {})} />}
              </Panel>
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
            </div>

            <div className="min-w-0 space-y-6">
            <Panel title="What the Bot Did" meta={<span className="font-mono text-xs text-muted tabular">{metrics.data.cycles.toLocaleString("en-US")} cycles</span>}>
              <div className="space-y-6 p-5">
                <div>
                  <p className="mb-3 font-mono text-xs text-muted">Outcomes</p>
                  <BarList rows={toRows(metrics.data.byOutcome)} total={metrics.data.cycles} empty="No cycles in this window." tone={OUTCOME_TONE} />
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

              <Panel title="Execution" meta={<span className="font-mono text-xs text-muted tabular">{metrics.data.execution.attempted} live attempts</span>}>
                {/* two inner columns only from xl: below that a column is too narrow for label, value and hint */}
                <dl className="grid gap-x-8 p-5 xl:grid-cols-2">
                  <div>
                    <Metric
                      label="Success rate"
                      value={rate(metrics.data.execution.successRate)}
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
