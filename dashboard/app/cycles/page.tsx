import type { Metadata } from "next";
import Link from "next/link";
import { CycleTable } from "@/components/cycles/cycle-table";
import { OUTCOMES } from "@/components/ui/outcome-badge";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { SectionError } from "@/components/ui/section-error";
import { api, settle } from "@/lib/api/client";
import { dateTimeUtc } from "@/lib/format";

export const metadata: Metadata = { title: "Cycles" };

type Search = Promise<Record<string, string | string[] | undefined>>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const PAGE_SIZE = 50;

export default async function CyclesPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const status = await settle(api.status());
  const tickers = status.ok ? status.data.stocks.map((s) => s.ticker).sort() : [];

  const filter = {
    outcome: OUTCOMES.includes(one(sp.outcome) ?? "") ? one(sp.outcome) : undefined,
    ticker: /^[A-Z0-9]{1,8}$/.test(one(sp.ticker) ?? "") ? one(sp.ticker) : undefined,
    mode: one(sp.mode) === "LIVE" || one(sp.mode) === "DRY_RUN" ? one(sp.mode) : undefined,
  };
  const before = one(sp.before);
  const filtered = Boolean(filter.outcome || filter.ticker || filter.mode);
  const res = await settle(api.cycles({ ...filter, before, limit: PAGE_SIZE }));

  // cursor paging (docs/API.md): ?before=<nextBefore> steps back in time; links keep the filters
  const href = (cursor?: string | null) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v) q.set(k, v);
    if (cursor) q.set("before", cursor);
    const s = q.toString();
    return s ? `/cycles?${s}` : "/cycles";
  };

  const select = "min-h-11 rounded-[4px] border border-border-strong bg-surface pl-3 pr-10 text-sm text-text";

  return (
    <div className="space-y-8">
      <PageHeader title="Cycles">
        <p>Every tick the bot logs, newest first: one record every 15 s, including the ones that decided to do nothing.</p>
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
          res.ok && res.data.items.length > 0 ? (
            <span className="font-mono text-xs text-muted tabular">
              {before ? `before ${dateTimeUtc(before)}` : "newest"} · {res.data.items.length} shown
            </span>
          ) : null
        }
      >
        {!res.ok ? (
          <SectionError what="cycles" error={res.error} />
        ) : res.data.items.length === 0 ? (
          <div className="px-5 py-10 text-center">
            <p className="text-text">{filtered ? "No cycles match these filters." : before ? "No older cycles." : "No cycles yet."}</p>
            <p className="mt-1 text-sm text-muted">
              {filtered ? "Widen one of them, or clear all filters to see the full log." : "Cycles appear as the bot logs them, one every 15 s."}
            </p>
          </div>
        ) : (
          <CycleTable cycles={res.data.items} caption={filtered ? "Filtered cycles" : "All cycles"} />
        )}
        {res.ok && (before || res.data.nextBefore) ? (
          <nav aria-label="Cycle log pages" className="flex items-center justify-between gap-3 border-t border-border px-4 py-2">
            {before ? (
              <Link href={href()} className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline-offset-4 hover:underline">
                Back to Newest
              </Link>
            ) : (
              <span />
            )}
            {res.data.nextBefore ? (
              <Link href={href(res.data.nextBefore)} className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline-offset-4 hover:underline">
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
