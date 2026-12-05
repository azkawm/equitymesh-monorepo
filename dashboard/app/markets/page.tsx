import { ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { ChartTable } from "@/components/charts/chart-table";
import { GapChart, GapLegend, type GapEvent, type GapMarker } from "@/components/charts/gap-chart";
import { PriceChart } from "@/components/charts/price-chart";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { SectionError } from "@/components/ui/section-error";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { WindowPicker } from "@/components/ui/window-picker";
import { api, isWindow, settle } from "@/lib/api/client";
import type { Window } from "@/lib/api/types";
import { ago, ageSec, bps, priceE8, shortHex, STOCK_DECIMALS, timeUtc, units, usdt } from "@/lib/format";
import { chainName } from "@/lib/server/chains";

export const metadata: Metadata = { title: "Markets" };

type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) || undefined;
const TRADE_EVENTS: GapEvent[] = ["EXECUTED", "SIMULATED", "PARTIAL"];
const DEFAULT_WINDOW: Window = "1h";

// One stock at a time: venues now, gap and pool prices over the window, and recent swaps.
export default async function MarketsPage({ searchParams }: { searchParams: Search }) {
  const sp = await searchParams;
  const [status, markets, oracles] = await Promise.all([settle(api.status()), settle(api.markets()), settle(api.oracleLatest())]);
  const tickers = markets.ok ? markets.data.map((m) => m.ticker) : status.ok ? status.data.stocks.map((s) => s.ticker) : [];
  const ticker = tickers.includes(one(sp.ticker) ?? "") ? one(sp.ticker)! : (tickers[0] ?? null);
  // the last hour by default: the bot answers a gap within seconds, which a 24 h axis squeezes into a few pixels
  const w: Window = isWindow(one(sp.window)) ? (one(sp.window) as Window) : DEFAULT_WINDOW;
  const href = (t: string, win: Window) => `/markets?ticker=${t}${win === DEFAULT_WINDOW ? "" : `&window=${win}`}`;

  if (!ticker) {
    return (
      <div className="space-y-8">
        <PageHeader title="Markets" />
        <Panel title="Markets">
          {!markets.ok ? <SectionError what="markets" error={markets.error} /> : <p className="px-5 py-6 text-sm text-muted">No market data yet: the bot writes it with its first cycle.</p>}
        </Panel>
      </div>
    );
  }

  const [gap, pools, trades, rejected, swaps] = await Promise.all([
    settle(api.gap(ticker, w)),
    settle(api.pools(ticker, w)),
    settle(api.trades({ ticker, limit: 100 })),
    settle(api.cycles({ ticker, outcome: "REJECTED", limit: 100 })),
    settle(api.swaps({ ticker, limit: 15 })),
  ]);
  const domain: [number, number] | null = gap.ok ? [Date.parse(gap.data.from), Date.parse(gap.data.to)] : pools.ok ? [Date.parse(pools.data.from), Date.parse(pools.data.to)] : null;
  const reference = domain ? await settle(api.reference({ ticker, from: new Date(domain[0]).toISOString(), to: new Date(domain[1]).toISOString(), limit: 500 })) : null;

  const market = markets.ok ? markets.data.find((m) => m.ticker === ticker) : undefined;
  const view = market?.view;
  // round trip = the LP fee on both pools (lpFee 3000 = 0.30%)
  const lpFee = view?.venues[0]?.lpFee ?? 3000;
  const floorBps = (lpFee / 10_000) * 2 * 100;

  const inDomain = (t: number) => domain !== null && t >= domain[0] && t <= domain[1];
  const markers: GapMarker[] = [
    ...(trades.ok ? trades.data.items : [])
      .filter((t) => TRADE_EVENTS.includes(t.outcome as GapEvent) && t.gapBps !== null)
      .map((t) => ({ t: Date.parse(t.startedAt), gapBps: t.gapBps!, event: t.outcome as GapEvent, cycleId: t.cycleId })),
    ...(rejected.ok ? rejected.data.items : [])
      .filter((c) => c.gapBps !== null)
      .map((c) => ({ t: Date.parse(c.startedAt), gapBps: c.gapBps!, event: "REJECTED" as const, cycleId: c.cycleId })),
  ].filter((m) => inDomain(m.t));

  return (
    <div className="space-y-8">
      <PageHeader title="Markets" aside={<WindowPicker value={w} href={(win) => href(ticker, win)} />}>
        <p>One stock across its venues: price now, how far the pools drifted apart over time, and who traded them.</p>
      </PageHeader>

      <nav aria-label="Stock" className="flex flex-wrap gap-2">
        {(markets.ok ? markets.data : []).map((m) => (
          <Link
            key={m.ticker}
            href={href(m.ticker, w)}
            aria-current={m.ticker === ticker ? "page" : undefined}
            className={`press inline-flex min-h-11 items-center gap-3 rounded-[4px] border px-4 ${
              m.ticker === ticker ? "border-signal bg-surface-raised" : "border-border-strong hover:border-text"
            }`}
          >
            <span className="font-mono text-sm font-medium text-text">{m.ticker}</span>
            <span className="font-mono text-xs text-muted tabular">gap {bps(m.view.gapBps)}</span>
            {m.view.priceError ? <span className="font-mono text-xs text-warning">no price</span> : null}
          </Link>
        ))}
      </nav>

      <Panel
        title={`Venues · ${ticker}`}
        meta={view ? <span className="font-mono text-xs text-muted">as of {timeUtc(view.takenAt)} · {ago(ageSec(view.takenAt))}</span> : null}
      >
        {!markets.ok ? (
          <SectionError what="venues" error={markets.error} />
        ) : !view ? (
          <p className="px-5 py-6 text-sm text-muted">No snapshot for {ticker} yet.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-baseline gap-x-8 gap-y-2 border-b border-border px-5 py-4">
              <div>
                <p className="font-mono text-xs text-muted">Reference</p>
                <p className="mt-1 font-mono text-2xl tabular">{priceE8(view.reference?.stockPriceE8 ?? null)}</p>
              </div>
              <p className="font-mono text-xs text-muted">
                {view.reference ? `${view.reference.source}${view.reference.provider ? ` · ${view.reference.provider}` : ""} · age ${view.reference.ageSec}s` : "no reference"}
                {view.reference?.provider === "simulation" ? <span className="ml-2 text-warning">simulated, not market data</span> : null}
              </p>
              <div className="ml-auto text-right">
                <p className="font-mono text-xs text-muted">Gap</p>
                <p className="mt-1 font-mono text-2xl tabular">{bps(view.gapBps)}</p>
              </div>
            </div>
            {/* below lg the table would scroll its hook column off-screen: one block per venue instead */}
            <ul aria-label={`${ticker} on each venue`} className="lg:hidden">
              {view.venues.map((v) => (
                <li key={v.chainId} className="border-b border-border px-5 py-4 last:border-b-0">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <span>{v.name}</span>
                    {view.cheapestChainId === v.chainId && view.gapBps ? <span className="font-mono text-xs text-primary">cheapest</span> : null}
                    {view.richestChainId === v.chainId && view.gapBps ? <span className="font-mono text-xs text-signal">richest</span> : null}
                    <span className="font-mono text-xs text-muted">block {v.blockNumber.toLocaleString("en-US")}</span>
                  </p>
                  <dl className="mt-3 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                    <div>
                      <dt className="font-mono text-xs text-muted">Mid (mUSDT)</dt>
                      <dd className="font-mono tabular">{priceE8(v.midPriceE8)}</dd>
                    </div>
                    <div>
                      <dt className="font-mono text-xs text-muted">vs Reference</dt>
                      <dd className="font-mono tabular">{bps(v.deviationBps)}</dd>
                    </div>
                    <div>
                      <dt className="font-mono text-xs text-muted">Hook</dt>
                      <dd>{v.paused ? <StatusIndicator status="warning" label="Paused" /> : <StatusIndicator status="pass" label="Live" />}</dd>
                    </div>
                    <div>
                      <dt className="font-mono text-xs text-muted">LP Fee</dt>
                      <dd className="font-mono tabular">{(v.lpFee / 10_000).toFixed(2)}%</dd>
                    </div>
                    <div className="col-span-2">
                      <dt className="font-mono text-xs text-muted">Bot Holds</dt>
                      <dd className="font-mono text-xs tabular">
                        {units(v.bot.stock, STOCK_DECIMALS, 2)} {ticker} · {usdt(v.bot.quote)}
                      </dd>
                    </div>
                  </dl>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full min-w-[46rem] text-left text-sm">
                <caption className="sr-only">{ticker} on each venue</caption>
                <thead>
                  <tr className="border-b border-border font-mono text-xs text-muted">
                    <th scope="col" className="px-4 py-2.5 font-normal">Venue</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Mid (mUSDT)</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">vs Reference</th>
                    <th scope="col" className="px-4 py-2.5 font-normal">Hook</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">LP Fee</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Bot Holds</th>
                  </tr>
                </thead>
                <tbody>
                  {view.venues.map((v) => (
                    <tr key={v.chainId} className="border-b border-border last:border-b-0">
                      <th scope="row" className="px-4 py-3 font-normal">
                        {v.name}
                        {view.cheapestChainId === v.chainId && view.gapBps ? <span className="ml-2 font-mono text-xs text-primary">cheapest</span> : null}
                        {view.richestChainId === v.chainId && view.gapBps ? <span className="ml-2 font-mono text-xs text-signal">richest</span> : null}
                        <span className="block font-mono text-xs text-muted">block {v.blockNumber.toLocaleString("en-US")}</span>
                      </th>
                      <td className="px-4 py-3 text-right font-mono tabular">{priceE8(v.midPriceE8)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular">{bps(v.deviationBps)}</td>
                      <td className="px-4 py-3">{v.paused ? <StatusIndicator status="warning" label="Paused" /> : <StatusIndicator status="pass" label="Live" />}</td>
                      <td className="px-4 py-3 text-right font-mono tabular">{(v.lpFee / 10_000).toFixed(2)}%</td>
                      <td className="px-4 py-3 text-right font-mono text-xs tabular">
                        {units(v.bot.stock, STOCK_DECIMALS, 2)} {ticker}
                        <span className="block text-muted">{usdt(v.bot.quote)}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {oracles.ok && oracles.data.items.some((o) => o.ticker === ticker) ? (
              <div className="flex flex-col gap-2 border-t border-border px-5 py-3 text-sm sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-6">
                <span className="font-mono text-xs text-muted">On-chain oracle (feed)</span>
                {oracles.data.items
                  .filter((o) => o.ticker === ticker)
                  .map((o) => (
                    // name and values each stay whole, so a narrow screen wraps between them, never inside
                    <span key={o.chainId} className="flex flex-wrap items-center gap-x-2">
                      <span className="whitespace-nowrap">{o.chainName}</span>
                      <span className="inline-flex items-center gap-2 whitespace-nowrap">
                        <span className="font-mono tabular">{priceE8(o.priceE8)}</span>
                        <span className="font-mono text-xs text-muted">{ago(o.ageSec)}</span>
                        {o.stale ? <StatusIndicator status="warning" label="Stale" /> : <StatusIndicator status="pass" label="Fresh" />}
                      </span>
                    </span>
                  ))}
              </div>
            ) : null}
            {view.errors.length > 0 ? (
              <ul className="border-t border-border px-5 py-3 text-sm text-warning">
                {view.errors.map((e, i) => (
                  <li key={i}>
                    Bot can&apos;t reach {e.name} ({e.message.replace(/\.$/, "")}), so it left this venue out of the cycle.
                    {pools.ok && pools.data.chains.some((c) => c.chainId === e.chainId)
                      ? " The chain is still indexed: its pool price below comes from the indexer's own RPC."
                      : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        )}
      </Panel>

      <Panel title="Gap Over Time" meta={gap.ok ? <span className="font-mono text-xs text-muted">{gap.data.items.length} × {gap.data.interval} samples</span> : null}>
        {!gap.ok || !domain ? (
          <SectionError what="the gap series" error={gap.ok ? "no time range" : gap.error} />
        ) : gap.data.items.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted">No pool prices in this window yet. The gap needs the indexer and at least two chains with a price.</p>
        ) : (
          <div className="space-y-4 p-5">
            <GapLegend floorBps={floorBps} />
            <GapChart
              label={`${ticker} cross-chain gap over ${w}`}
              floorBps={floorBps}
              domain={domain}
              markers={markers}
              points={gap.data.items.map((s) => ({
                t: Date.parse(s.t),
                gapBps: s.gapBps,
                note: s.gapBps === 0 ? "All pools level" : `${chainName(s.cheapestChainId)} cheapest, ${chainName(s.richestChainId)} richest`,
              }))}
            />
            <p className="text-xs text-muted">
              Sampled from every indexed pool, including chains the bot is not trading. Markers are the bot&apos;s cycles for {ticker} and sit at the gap the bot saw;
              select one to open it.
            </p>
            <ChartTable
              summary={`Show as a Table (${gap.data.items.length} samples)`}
              caption={`${ticker} cross-chain gap per ${gap.data.interval} sample, newest first`}
              columns={[{ label: "Time (UTC)" }, { label: "Gap", numeric: true }, { label: "Cheapest" }, { label: "Richest" }]}
              rows={[...gap.data.items].reverse().map((g) => ({
                key: g.t,
                cells: [
                  `${g.t.slice(5, 10)} ${g.t.slice(11, 16)}`,
                  bps(g.gapBps),
                  g.gapBps ? chainName(g.cheapestChainId) : "level",
                  g.gapBps ? chainName(g.richestChainId) : "level",
                ],
              }))}
            />
            {markers.length > 0 ? (
              <ChartTable
                summary={`Show the Marked Cycles (${markers.length})`}
                caption={`The bot's ${ticker} cycles marked on the chart, newest first`}
                columns={[{ label: "Time (UTC)" }, { label: "Outcome" }, { label: "Gap", numeric: true }, { label: "Cycle" }]}
                rows={[...markers]
                  .sort((x, y) => y.t - x.t)
                  .map((m) => ({
                    key: m.cycleId,
                    cells: [
                      new Date(m.t).toISOString().slice(5, 19).replace("T", " "),
                      m.event.toLowerCase(),
                      bps(m.gapBps),
                      <Link key="l" href={`/cycles/${m.cycleId}`} className="inline-flex min-h-11 items-center text-primary underline-offset-4 hover:underline">
                        Open
                      </Link>,
                    ],
                  }))}
              />
            ) : null}
          </div>
        )}
      </Panel>

      <Panel title="Pool Price by Chain" meta={pools.ok ? <span className="font-mono text-xs text-muted">mUSDT · {pools.data.interval} closes</span> : null}>
        {!pools.ok || !domain ? (
          <SectionError what="pool prices" error={pools.ok ? "no time range" : pools.error} />
        ) : pools.data.chains.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted">No indexed pool prices for {ticker} yet.</p>
        ) : (
          <div className="p-5">
            <PriceChart
              label={`${ticker} pool price per chain over ${w}`}
              domain={domain}
              series={pools.data.chains.map((c) => ({ chainId: c.chainId, name: c.name, points: c.candles.map((k) => ({ t: Date.parse(k.t), price: Number(k.close) / 1e8 })) }))}
              reference={reference?.ok ? reference.data.items.map((r) => ({ t: Date.parse(r.observedAt), price: Number(r.priceE8) / 1e8 })) : []}
            />
            {reference && !reference.ok ? <p className="mt-2 text-xs text-warning">Reference price unavailable: {reference.error}</p> : null}
            <ChartTable
              summary={`Show as a Table (${pools.data.chains[0]?.candles.length ?? 0} closes)`}
              caption={`${ticker} pool close per chain and the reference price, per ${pools.data.interval}, newest first`}
              columns={[{ label: "Time (UTC)" }, ...pools.data.chains.map((c) => ({ label: c.name, numeric: true })), { label: "Reference", numeric: true }]}
              rows={priceRows(pools.data.chains, reference?.ok ? reference.data.items : [])}
            />
          </div>
        )}
      </Panel>

      <Panel title="Recent Swaps" meta={<span className="font-mono text-xs text-muted">bot, noise trader and anyone else</span>}>
        {!swaps.ok ? (
          <SectionError what="swaps" error={swaps.error} />
        ) : swaps.data.items.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted">No swaps on the {ticker} pools yet.</p>
        ) : (
          <>
            {/* below md: one block per swap instead of a seven-column scroller */}
            <ul aria-label={`Latest swaps on the ${ticker} pools`} className="md:hidden">
              {swaps.data.items.map((s) => (
                <li key={`${s.chainId}-${s.txHash}-${s.logIndex}`} className="border-b border-border px-4 py-3 last:border-b-0">
                  <p className="flex items-center justify-between gap-3 whitespace-nowrap font-mono text-xs tabular">
                    <span>
                      {s.time.slice(5, 10)} {timeUtc(s.time)}
                    </span>
                    <span className="font-sans text-sm">{s.chainName}</span>
                  </p>
                  <p className="mt-1 flex flex-wrap gap-x-3 font-mono text-xs text-muted tabular">
                    <span>{s.traderLabel === "bot" ? <span className="text-signal">bot</span> : s.traderLabel === "noise" ? "noise trader" : "other"}</span>
                    <span>{s.side === "BUY" ? "buy" : "sell"}</span>
                    <span className="text-text">
                      {units(s.stockAmount, STOCK_DECIMALS, 4)} {ticker}
                    </span>
                    <span>{usdt(s.quoteAmount)}</span>
                    <span>at {priceE8(s.priceE8)}</span>
                  </p>
                  {s.explorerUrl ? (
                    <a href={s.explorerUrl} title={s.txHash} className="relative inline-flex min-h-11 items-center gap-1 font-mono text-xs text-primary underline-offset-4 hover:underline">
                      {shortHex(s.txHash)}
                      <ArrowUpRight aria-hidden="true" size={12} />
                      <span className="sr-only"> (opens block explorer)</span>
                    </a>
                  ) : (
                    <p className="mt-1 font-mono text-xs text-muted">{shortHex(s.txHash)}</p>
                  )}
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto md:block">
              <table className="w-full min-w-[44rem] text-left text-sm">
                <caption className="sr-only">Latest swaps on the {ticker} pools</caption>
                <thead>
                  <tr className="border-b border-border font-mono text-xs text-muted">
                    <th scope="col" className="px-4 py-2.5 font-normal">Time</th>
                    <th scope="col" className="px-4 py-2.5 font-normal">Chain</th>
                    <th scope="col" className="px-4 py-2.5 font-normal">Trader</th>
                    <th scope="col" className="px-4 py-2.5 font-normal">Side</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Amount</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Price</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Tx</th>
                  </tr>
                </thead>
                <tbody>
                  {swaps.data.items.map((s) => (
                    <tr key={`${s.chainId}-${s.txHash}-${s.logIndex}`} className="border-b border-border last:border-b-0">
                      <td className="whitespace-nowrap px-4 py-2.5 font-mono text-xs tabular">
                        {s.time.slice(5, 10)} {timeUtc(s.time)}
                      </td>
                      <td className="px-4 py-2.5">{s.chainName}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{s.traderLabel === "bot" ? <span className="text-signal">bot</span> : s.traderLabel === "noise" ? "noise trader" : "other"}</td>
                      <td className="px-4 py-2.5 font-mono text-xs">{s.side === "BUY" ? "buy" : "sell"}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular">
                        {units(s.stockAmount, STOCK_DECIMALS, 4)} {ticker}
                        <span className="block text-muted">{usdt(s.quoteAmount)}</span>
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular">{priceE8(s.priceE8)}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs">
                        {s.explorerUrl ? (
                          <a href={s.explorerUrl} title={s.txHash} className="relative inline-flex min-h-11 items-center gap-1 text-primary underline-offset-4 hover:underline">
                            {shortHex(s.txHash)}
                            <ArrowUpRight aria-hidden="true" size={12} />
                            <span className="sr-only"> (opens block explorer)</span>
                          </a>
                        ) : (
                          shortHex(s.txHash)
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}

// One row per candle time: each chain's close then, and the latest reference observed by then.
function priceRows(chains: { chainId: number; candles: { t: string; close: string }[] }[], reference: { observedAt: string; priceE8: string }[]) {
  const times = [...new Set(chains.flatMap((c) => c.candles.map((k) => k.t)))].sort().reverse();
  const close = new Map(chains.map((c) => [c.chainId, new Map(c.candles.map((k) => [k.t, k.close]))]));
  const refs = [...reference].sort((x, y) => x.observedAt.localeCompare(y.observedAt));
  return times.map((t) => {
    const ref = refs.findLast((r) => r.observedAt <= t);
    return {
      key: t,
      cells: [`${t.slice(5, 10)} ${t.slice(11, 16)}`, ...chains.map((c) => priceE8(close.get(c.chainId)?.get(t) ?? null)), priceE8(ref?.priceE8 ?? null)],
    };
  });
}
