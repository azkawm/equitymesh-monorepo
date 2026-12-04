import { ArrowRight, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { CycleTable } from "@/components/cycles/cycle-table";
import { Metric } from "@/components/ui/metric";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { listCycles } from "@/lib/data";
import { needsAttention, summarize } from "@/lib/derive";
import { bps, ms, pct, units } from "@/lib/format";

// Overview answers one question first: does anything need the operator right now?
// The BOT_SPEC §2.4 metrics follow, then the latest cycles.
export default async function OverviewPage() {
  const newestFirst = await listCycles();
  const oldestFirst = [...newestFirst].reverse();
  const attention = needsAttention(oldestFirst);
  const s = summarize(oldestFirst);
  const assets = newestFirst[0]?.assets;
  const fmt = (v: bigint) => (assets ? `${v > 0n ? "+" : ""}${units(v.toString(), assets.quoteDecimals)} ${assets.quoteSymbol}` : "n/a");
  const maxRejections = Math.max(1, ...s.rejectionsByReason.map((r) => r.count));
  const liveAttempts = s.live.executed + s.live.partial + s.live.failed;

  return (
    <div className="space-y-10">
      <PageHeader title="Overview">
        <p>{s.cycles} cycles in this log. Start with anything below that needs a decision.</p>
      </PageHeader>

      <section aria-labelledby="attention-title">
        <h2 id="attention-title" className="sr-only">
          Needs attention
        </h2>
        {attention.length === 0 ? (
          <p className="rounded-md border border-border bg-surface px-5 py-4 text-sm text-muted">
            Nothing needs you. The breaker is closed and no position is one-sided.
          </p>
        ) : (
          <ul className="bracketed divide-y divide-border rounded-md border border-warning/60 bg-surface">
            {attention.map((a) => (
              <li key={a.title} className="flex flex-wrap items-start justify-between gap-4 px-5 py-4">
                <div className="flex gap-3">
                  <TriangleAlert aria-hidden="true" size={18} className="mt-0.5 shrink-0 text-warning" />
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
                    Open {a.cycleId}
                    <ArrowRight aria-hidden="true" size={15} />
                  </Link>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <Panel title="Decisions" meta={<span className="font-mono text-xs text-muted tabular">{s.opportunities} opportunities</span>}>
          <div className="grid gap-6 p-5 sm:grid-cols-[12rem_1fr]">
            <dl>
              <Metric label="Opportunities" value={String(s.opportunities)} />
              <Metric label="Approved" value={String(s.approved)} tone="success" />
              <Metric label="Rejected" value={String(s.opportunities - s.approved)} tone="danger" />
              <Metric label="Median decision" value={ms(s.medianDecisionMs)} hint="monitor + strategy + risk" />
            </dl>
            <div>
              <p className="font-mono text-xs text-muted">Rejections by Reason</p>
              {s.rejectionsByReason.length === 0 ? (
                <p className="mt-3 text-sm text-muted">No rejections in this log.</p>
              ) : (
                <ul className="mt-3 space-y-3">
                  {s.rejectionsByReason.map((r) => (
                    <li key={r.reasonCode}>
                      <div className="flex items-baseline justify-between gap-3 font-mono text-xs">
                        <span className="text-text">{r.reasonCode}</span>
                        <span className="text-muted tabular">{r.count}</span>
                      </div>
                      <div aria-hidden="true" className="mt-1.5 h-1.5 rounded-full bg-surface-raised">
                        <div className="h-full rounded-full bg-danger/80" style={{ width: `${(r.count / maxRejections) * 100}%` }} />
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Panel>

        <Panel title="Live Execution" meta={<span className="font-mono text-xs text-muted tabular">{liveAttempts} attempts</span>}>
          <dl className="p-5">
            <Metric label="Success rate" value={pct(s.live.executed, liveAttempts)} hint={`${s.live.executed} executed · ${s.live.partial} partial · ${s.live.failed} failed`} />
            <Metric label="Estimated net" value={fmt(s.estimatedNet)} hint="executed cycles" />
            <Metric label="Realized net" value={fmt(s.realizedNet)} tone={s.realizedNet >= 0n ? "success" : "danger"} emphasis />
          </dl>
          <div className="border-t border-border p-5">
            <p className="font-mono text-xs text-muted">Gap Before → After</p>
            {s.gap.length === 0 ? (
              <p className="mt-3 text-sm text-muted">No executed trades yet.</p>
            ) : (
              <ul className="mt-3 space-y-2 font-mono text-sm">
                {s.gap.map((g) => (
                  <li key={g.cycleId} className="flex items-center justify-between gap-3">
                    <Link href={`/cycles/${g.cycleId}`} className="inline-flex min-h-11 items-center text-text underline-offset-4 hover:underline">
                      {g.ticker} · {g.cycleId}
                    </Link>
                    <span className="tabular text-muted">
                      {bps(g.beforeBps)} → <span className="text-text">{bps(g.afterBps)}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </Panel>
      </div>

      <Panel
        title="Latest Cycles"
        meta={
          <Link href="/cycles" className="inline-flex min-h-9 items-center gap-1 font-mono text-xs text-primary underline-offset-4 hover:underline">
            All cycles
            <ArrowRight aria-hidden="true" size={13} />
          </Link>
        }
      >
        <CycleTable cycles={newestFirst.slice(0, 6)} caption="Six most recent cycles" />
      </Panel>
    </div>
  );
}
