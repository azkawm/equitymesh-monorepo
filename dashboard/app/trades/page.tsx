import { ArrowRight, ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { OutcomeBadge } from "@/components/ui/outcome-badge";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { SectionError } from "@/components/ui/section-error";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { api, settle } from "@/lib/api/client";
import type { TradeItem } from "@/lib/api/types";
import { bps, dateTimeUtc, QUOTE, shortHex, STOCK_DECIMALS, units, usdt } from "@/lib/format";
import { chainName } from "@/lib/server/chains";

export const metadata: Metadata = { title: "Trades" };

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const PAGE_SIZE = 20;

// Every cycle that sent swaps (LIVE) or simulated them (DRY_RUN), with both legs and links to
// the transactions on each chain's explorer: the evidence that the loop really ran.
export default async function TradesPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const status = await settle(api.status());
  const tickers = status.ok ? status.data.stocks.map((s) => s.ticker).sort() : [];
  const filter = {
    ticker: /^[A-Z0-9]{1,8}$/.test(one(sp.ticker) ?? "") ? one(sp.ticker) : undefined,
    mode: one(sp.mode) === "LIVE" || one(sp.mode) === "DRY_RUN" ? one(sp.mode) : undefined,
  };
  const before = one(sp.before);
  const res = await settle(api.trades({ ...filter, before, limit: PAGE_SIZE }));
  const href = (cursor?: string | null) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(filter)) if (v) q.set(k, v);
    if (cursor) q.set("before", cursor);
    const s = q.toString();
    return s ? `/trades?${s}` : "/trades";
  };
  const select = "min-h-11 rounded-[4px] border border-border-strong bg-surface pl-3 pr-10 text-sm text-text";

  return (
    <div className="space-y-8">
      <PageHeader title="Trades">
        <p>Every cycle that sent its two legs (live) or simulated them (dry run), newest first. Live legs link to the transaction on each chain.</p>
      </PageHeader>

      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Filter trades">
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
        <button type="submit" className="press min-h-11 rounded-[4px] bg-primary px-4 text-sm font-medium text-canvas hover:bg-[#66efff]">
          Apply Filters
        </button>
        {filter.ticker || filter.mode ? (
          <Link href="/trades" className="inline-flex min-h-11 items-center px-2 text-sm text-primary underline-offset-4 hover:underline">
            Clear
          </Link>
        ) : null}
      </form>

      {!res.ok ? (
        <Panel title="Trades">
          <SectionError what="trades" error={res.error} />
        </Panel>
      ) : res.data.items.length === 0 ? (
        <Panel title="Trades">
          <div className="px-5 py-10 text-center">
            <p className="text-text">{filter.ticker || filter.mode ? "No trades match these filters." : "No trades yet."}</p>
            <p className="mt-1 text-sm text-muted">A trade appears when the risk engine approves an opportunity and the bot sends (or simulates) both legs.</p>
          </div>
        </Panel>
      ) : (
        <ul className="space-y-4">
          {res.data.items.map((t) => (
            <li key={t.cycleId}>
              <TradeCard t={t} />
            </li>
          ))}
        </ul>
      )}

      {res.ok && (before || res.data.nextBefore) ? (
        <nav aria-label="Trade pages" className="flex items-center justify-between gap-3">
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
    </div>
  );
}

function TradeCard({ t }: { t: TradeItem }) {
  const live = t.mode === "LIVE";
  return (
    <article className={`rounded-md border bg-surface ${t.outcome === "EXECUTED" && live ? "bracketed border-border" : "border-border"}`} aria-label={`${t.ticker} trade at ${dateTimeUtc(t.startedAt)}`}>
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-border px-5 py-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-mono text-sm font-medium">{t.ticker}</span>
          <OutcomeBadge outcome={t.outcome} />
          <span className="font-mono text-xs text-muted">{live ? "Live" : "Dry run"}</span>
          <span className="font-mono text-xs text-muted tabular">{dateTimeUtc(t.startedAt)}</span>
        </div>
        <Link href={`/cycles/${t.cycleId}`} className="inline-flex min-h-11 items-center gap-1 font-mono text-xs text-primary underline-offset-4 hover:underline">
          Cycle detail
          <ArrowRight aria-hidden="true" size={13} />
        </Link>
      </header>

      <div className="grid gap-x-8 gap-y-4 px-5 py-4 text-sm sm:grid-cols-4">
        <Fact k="Route" v={t.buyChainId && t.sellChainId ? `${chainName(t.buyChainId)} → ${chainName(t.sellChainId)}` : "n/a"} />
        <Fact k="Size" v={usdt(t.quoteIn)} mono />
        <Fact k="Gap Before → After" v={`${bps(t.gapBps)} → ${bps(t.gapAfterBps)}`} mono />
        <Fact
          k={t.actualNet ? "Realized Net" : "Estimated Net"}
          v={usdt(t.actualNet ?? t.estimatedNet, true)}
          hint={t.actualNet && t.estimatedNet ? `estimate ${usdt(t.estimatedNet, true)}` : undefined}
          mono
          strong={Boolean(t.actualNet)}
        />
      </div>

      <ul className="divide-y divide-border border-t border-border">
        {t.legs.map((l) => {
          const buy = l.side === "BUY";
          const inUnits = buy ? `${units(l.amountIn, QUOTE.decimals)} ${QUOTE.symbol}` : `${units(l.amountIn, STOCK_DECIMALS, 4)} ${t.ticker}`;
          const outRaw = l.amountOut ?? l.quotedAmountOut;
          const outUnits = buy ? `${units(outRaw, STOCK_DECIMALS, 4)} ${t.ticker}` : `${units(outRaw, QUOTE.decimals)} ${QUOTE.symbol}`;
          const status = l.status === "CONFIRMED" ? "pass" : l.status === "NOT_SENT" ? "pending" : "rejected";
          return (
            <li key={`${l.side}-${l.attempt}`} className="grid gap-3 px-5 py-3 text-sm sm:grid-cols-[11rem_1fr_auto] sm:items-center">
              <div>
                <p className="font-medium">
                  {buy ? "Buy" : "Sell"}
                  {l.attempt > 1 ? ` · retry ${l.attempt}` : ""}
                </p>
                <p className="text-muted">{l.chainName}</p>
              </div>
              <div className="min-w-0 font-mono text-xs text-muted">
                <p className="break-words">
                  {inUnits} → {outUnits}
                  {l.amountOut ? "" : " (quoted)"}
                </p>
                {l.revertReason ? <p className="mt-1 text-danger">revert: {l.revertReason}</p> : null}
                <p className="mt-1">
                  {l.explorerUrl && l.txHash ? (
                    <a href={l.explorerUrl} title={l.txHash} className="inline-flex min-h-11 items-center gap-1 text-primary underline-offset-4 hover:underline">
                      {shortHex(l.txHash, 8, 6)}
                      <ArrowUpRight aria-hidden="true" size={12} />
                      <span className="sr-only"> (opens block explorer)</span>
                    </a>
                  ) : l.status === "NOT_SENT" ? (
                    "Not sent: dry run simulated this leg"
                  ) : (
                    "No transaction hash recorded"
                  )}
                  {l.gasUsed ? <span className="ml-3">gas {l.gasUsed.toLocaleString("en-US")}</span> : null}
                </p>
              </div>
              <StatusIndicator status={status} label={l.status.replace("_", " ").toLowerCase()} />
            </li>
          );
        })}
      </ul>
    </article>
  );
}

function Fact({ k, v, hint, mono = false, strong = false }: { k: string; v: string; hint?: string; mono?: boolean; strong?: boolean }) {
  return (
    <div>
      <p className="font-mono text-xs text-muted">{k}</p>
      <p className={`mt-1 ${mono ? "font-mono tabular" : ""} ${strong ? "text-success" : "text-text"}`}>{v}</p>
      {hint ? <p className="font-mono text-xs text-muted">{hint}</p> : null}
    </div>
  );
}
