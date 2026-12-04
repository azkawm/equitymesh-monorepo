import type { Metadata } from "next";
import Link from "next/link";
import { CycleTable } from "@/components/cycles/cycle-table";
import { OUTCOMES } from "@/components/ui/outcome-badge";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { listCycles, type CycleFilter } from "@/lib/data";
import { tickers } from "@/lib/deployments";
import type { Outcome } from "@/lib/types/cycle-record";

export const metadata: Metadata = { title: "Cycles" };

type Search = Promise<Record<string, string | string[] | undefined>>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;

const PAGE_SIZE = 50;

export default async function CyclesPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const filter: CycleFilter = {
    outcome: OUTCOMES.includes(one(sp.outcome) as Outcome) ? (one(sp.outcome) as Outcome) : undefined,
    ticker: tickers.includes(one(sp.ticker) ?? "") ? one(sp.ticker) : undefined,
    mode: one(sp.mode) === "LIVE" || one(sp.mode) === "DRY_RUN" ? (one(sp.mode) as CycleFilter["mode"]) : undefined,
  };
  const filtered = Boolean(filter.outcome || filter.ticker || filter.mode);
  const all = await listCycles(filter);
  const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Number.parseInt(one(sp.page) ?? "1", 10) || 1));
  const cycles = all.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  // page links keep the active filters
  const pageHref = (p: number) => {
    const q = new URLSearchParams();
    if (filter.outcome) q.set("outcome", filter.outcome);
    if (filter.ticker) q.set("ticker", filter.ticker);
    if (filter.mode) q.set("mode", filter.mode);
    if (p > 1) q.set("page", String(p));
    const s = q.toString();
    return s ? `/cycles?${s}` : "/cycles";
  };

  const select = "min-h-11 rounded-[4px] border border-border-strong bg-surface px-3 text-sm text-text";

  return (
    <div className="space-y-8">
      <PageHeader title="Cycles">
        <p>Every tick the bot logs, newest first. One record per cycle, including the ones that decided to do nothing.</p>
      </PageHeader>

      {/* Plain GET form: works without JS, and every filtered view has its own URL. */}
      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter cycles">
        <label className="flex flex-col gap-1.5 font-mono text-xs text-muted">
          Outcome
          <select name="outcome" defaultValue={filter.outcome ?? ""} className={select}>
            <option value="">All</option>
            {OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 font-mono text-xs text-muted">
          Stock
          <select name="ticker" defaultValue={filter.ticker ?? ""} className={select}>
            <option value="">All</option>
            {tickers.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <label className="flex flex-col gap-1.5 font-mono text-xs text-muted">
          Mode
          <select name="mode" defaultValue={filter.mode ?? ""} className={select}>
            <option value="">All</option>
            <option value="LIVE">LIVE</option>
            <option value="DRY_RUN">DRY_RUN</option>
          </select>
        </label>
        <button type="submit" className="press min-h-11 rounded-[4px] bg-primary px-4 text-sm font-medium text-canvas hover:bg-[#7aa5ff]">
          Apply Filters
        </button>
        {filtered ? (
          <Link href="/cycles" className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline-offset-4 hover:underline">
            Clear
          </Link>
        ) : null}
      </form>

      <Panel
        title="Cycle Log"
        meta={
          <span className="font-mono text-xs text-muted tabular">
            {all.length === 0 ? "0 cycles" : `${(page - 1) * PAGE_SIZE + 1}-${(page - 1) * PAGE_SIZE + cycles.length} of ${all.length}`}
          </span>
        }
      >
        {all.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-text">No cycles match these filters.</p>
            <p className="mt-1 text-sm text-muted">Widen one of them, or clear all filters to see the full log.</p>
          </div>
        ) : (
          <CycleTable cycles={cycles} caption={filtered ? "Filtered cycles" : "All cycles"} />
        )}
        {pages > 1 ? (
          <nav aria-label="Cycle log pages" className="flex items-center justify-between gap-3 border-t border-border px-4 py-2">
            {page > 1 ? (
              <Link href={pageHref(page - 1)} className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline-offset-4 hover:underline">
                Newer
              </Link>
            ) : (
              <span />
            )}
            <span className="font-mono text-xs text-muted tabular">
              Page {page} of {pages}
            </span>
            {page < pages ? (
              <Link href={pageHref(page + 1)} className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline-offset-4 hover:underline">
                Older
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
      </Panel>
    </div>
  );
}
