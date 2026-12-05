import { ArrowLeft, ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PriceLadder } from "@/components/charts/price-ladder";
import { OutcomeBadge } from "@/components/ui/outcome-badge";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { api } from "@/lib/api/client";
import { bps, ms, priceE8, quote, units } from "@/lib/format";
import { cycleHeading, cycleTabTitle } from "@/lib/cycle-title";
import { chainName, txUrl } from "@/lib/server/chains";
import type { Costs } from "@/lib/types/cycle-record";

type Params = Promise<{ cycleId: string }>;

// same request as the page: api.cycle() is fetched once (React cache in lib/api/client.ts)
export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { cycleId } = await params;
  const c = await api.cycle(cycleId).catch(() => null);
  return { title: c ? cycleTabTitle(c.startedAt) : "Cycle not found" };
}

// gas is fractions of a cent on L2s, so those rows show 4 decimals instead of 2
const COST_ROWS: { key: keyof Costs; label: string; sign?: -1; shown?: number }[] = [
  { key: "quoteIn", label: "Quote In" },
  { key: "midEdge", label: "Mid Edge" },
  { key: "lpFeeBuy", label: "LP Fee, Buy", sign: -1 },
  { key: "lpFeeSell", label: "LP Fee, Sell", sign: -1 },
  { key: "priceImpact", label: "Price Impact", sign: -1 },
  { key: "gross", label: "Gross" },
  { key: "gasBuy", label: "Gas, Buy", sign: -1, shown: 4 },
  { key: "gasSell", label: "Gas, Sell", sign: -1, shown: 4 },
  { key: "rebalanceReserve", label: "Rebalance Reserve", sign: -1 },
  { key: "net", label: "Net" },
];

export default async function CycleDetailPage({ params }: { params: Params }) {
  const { cycleId } = await params;
  const c = await api.cycle(cycleId);
  if (!c) notFound();

  const { quoteDecimals: qd, quoteSymbol: qs } = c.assets;
  const fmtQ = (raw: string | null, signed = false) => quote(raw, qd, qs, { signed });
  const traded = c.ticker;

  return (
    <div className="space-y-8">
      <Link href="/cycles" className="inline-flex min-h-11 items-center gap-1.5 text-sm text-primary underline-offset-4 hover:underline">
        <ArrowLeft aria-hidden="true" size={15} />
        All Cycles
      </Link>

      <PageHeader
        title={cycleHeading(c.startedAt)}
        aside={
          <div className="flex flex-col items-start gap-1 sm:items-end">
            <OutcomeBadge outcome={c.outcome} />
            <span className="font-mono text-xs text-muted">{c.reasonCode}</span>
          </div>
        }
      >
        <p className="font-mono text-sm">
          {c.ticker ?? "All stocks"} · {c.mode === "LIVE" ? "Live" : "Dry run"} · {c.strategy.id}
          {c.session ? ` · NY ${c.session.nyTime}, market ${c.session.state.toLowerCase()}` : ""}
        </p>
        {/* the full id is what logs and the API use: one click selects it for copying */}
        <p className="mt-1 font-mono text-xs text-muted">
          ID <span className="select-all break-all">{c.cycleId}</span>
        </p>
      </PageHeader>

      {c.errors.length > 0 || c.breaker.open ? (
        <div className="bracketed rounded-md border border-warning/60 bg-surface px-5 py-4">
          {c.breaker.open ? (
            <p className="text-sm">
              <StatusIndicator status="warning" label="Breaker open" /> <span className="ml-2 font-mono text-xs text-muted">{c.breaker.reason}</span>
            </p>
          ) : null}
          {c.errors.map((e, i) => (
            <p key={i} className="mt-2 text-sm text-muted first:mt-0">
              <span className="font-mono text-xs text-warning">{e.stage}</span> {e.message}
            </p>
          ))}
        </div>
      ) : null}

      {!c.market && !c.proposal ? (
        <Panel title="Record">
          <p className="px-5 py-6 text-sm text-muted">
            {c.outcome === "HALTED"
              ? "The breaker was open, so the bot monitored and logged but did not evaluate a trade this cycle."
              : "This cycle stopped before a market snapshot was taken."}
          </p>
        </Panel>
      ) : null}

      {c.market ? (
        <Panel title={`Market · ${c.market.ticker}`} meta={<span className="font-mono text-xs text-muted">gap {bps(c.market.gapBps)}</span>}>
          <PriceLadder market={c.market} buyChainId={c.proposal?.buyChainId ?? null} sellChainId={c.proposal?.sellChainId ?? null} quoteSymbol={qs} />
          {/* below md: one block per venue, so the hook state is never scrolled off-screen */}
          <ul aria-label="Venue prices at the start of the cycle" className="border-t border-border md:hidden">
            {c.market.venues.map((v) => (
              <li key={v.chainId} className="border-b border-border px-4 py-3 last:border-b-0">
                <p className="flex flex-wrap items-baseline gap-x-2">
                  <span>{v.name}</span>
                  {c.proposal?.buyChainId === v.chainId ? <span className="font-mono text-xs text-signal">buy</span> : null}
                  {c.proposal?.sellChainId === v.chainId ? <span className="font-mono text-xs text-signal">sell</span> : null}
                </p>
                <dl className="mt-2 grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                  <div>
                    <dt className="font-mono text-xs text-muted">Mid ({qs})</dt>
                    <dd className="font-mono tabular">{priceE8(v.midPriceE8)}</dd>
                  </div>
                  <div>
                    <dt className="font-mono text-xs text-muted">vs Reference</dt>
                    <dd className="font-mono tabular">{bps(v.deviationBps)}</dd>
                  </div>
                  <div>
                    <dt className="font-mono text-xs text-muted">Hook</dt>
                    <dd>{v.hook.paused ? <StatusIndicator status="warning" label="Paused" /> : <StatusIndicator status="pass" label="Live" />}</dd>
                  </div>
                  <div>
                    <dt className="font-mono text-xs text-muted">Reference Age</dt>
                    <dd className="font-mono tabular">{v.oracle.ageSec}s</dd>
                  </div>
                </dl>
              </li>
            ))}
          </ul>
          <div className="hidden overflow-x-auto border-t border-border md:block">
            <table className="w-full min-w-[40rem] text-left text-sm">
              <caption className="sr-only">Venue prices at the start of the cycle</caption>
              <thead>
                <tr className="border-b border-border font-mono text-xs text-muted">
                  <th scope="col" className="px-4 py-2.5 font-normal">Venue</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-normal">Mid ({qs})</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-normal">vs Reference</th>
                  <th scope="col" className="px-4 py-2.5 font-normal">Hook</th>
                  <th scope="col" className="px-4 py-2.5 text-right font-normal">Reference Age</th>
                </tr>
              </thead>
              <tbody>
                {c.market.venues.map((v) => (
                  <tr key={v.chainId} className="border-b border-border last:border-b-0">
                    <th scope="row" className="px-4 py-3 font-normal">
                      {v.name}
                      {c.proposal?.buyChainId === v.chainId ? <span className="ml-2 font-mono text-xs text-signal">buy</span> : null}
                      {c.proposal?.sellChainId === v.chainId ? <span className="ml-2 font-mono text-xs text-signal">sell</span> : null}
                    </th>
                    <td className="px-4 py-3 text-right font-mono tabular">{priceE8(v.midPriceE8)}</td>
                    <td className="px-4 py-3 text-right font-mono tabular">{bps(v.deviationBps)}</td>
                    <td className="px-4 py-3">
                      {v.hook.paused ? <StatusIndicator status="warning" label="Paused" /> : <StatusIndicator status="pass" label="Live" />}
                    </td>
                    <td className="px-4 py-3 text-right font-mono tabular">{v.oracle.ageSec}s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="border-t border-border px-4 py-3 font-mono text-xs text-muted">
            Reference {priceE8(c.market.oracle?.stockPriceE8 ?? null)} {qs} · source {c.market.oracle?.source ?? "n/a"}
            {c.market.oracle?.provider ? ` (${c.market.oracle.provider})` : ""} · age {c.market.oracle?.ageSec ?? "n/a"}s
          </p>
        </Panel>
      ) : null}

      {c.proposal ? (
        <div className="grid gap-6 lg:grid-cols-2">
          <Panel title="Proposal" meta={<span className="font-mono text-xs text-muted">{c.proposal.action}</span>}>
            <dl className="divide-y divide-border px-5 text-sm">
              <Row k="Route" v={c.proposal.buyChainId && c.proposal.sellChainId ? `${chainName(c.proposal.buyChainId)} → ${chainName(c.proposal.sellChainId)}` : "n/a"} />
              <Row k="Size" v={fmtQ(c.proposal.quoteIn)} mono />
              <Row k="Expected Gross" v={fmtQ(c.proposal.expectedGross, true)} mono />
              <Row k="Rationale" v={c.proposal.rationale ?? "n/a"} />
            </dl>
          </Panel>

          <Panel title="Risk Checks" meta={c.risk ? <span className="font-mono text-xs text-muted">{c.risk.reasonCode}</span> : null}>
            {c.risk ? (
              <ul className="divide-y divide-border px-5">
                {c.risk.checks.map((ch) => (
                  <li key={ch.code} className="flex items-start justify-between gap-4 py-2.5 text-sm">
                    <span>
                      <span className="text-text">{ch.name}</span>
                      <span className="block font-mono text-xs text-muted">{ch.detail}</span>
                    </span>
                    <StatusIndicator status={ch.pass ? "pass" : "rejected"} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-5 py-6 text-sm text-muted">No trade was proposed, so the risk engine did not run.</p>
            )}
          </Panel>
        </div>
      ) : null}

      {c.costs.estimated ? (
        <Panel title="Costs" meta={<span className="font-mono text-xs text-muted">{qs}</span>}>
          <div className="overflow-x-auto">
            {/* no fixed width below sm: three short columns fit with tighter cells and wrapping labels */}
            <table className="w-full text-sm sm:min-w-[30rem]">
              <caption className="sr-only">Estimated and actual costs</caption>
              <thead>
                <tr className="border-b border-border font-mono text-xs text-muted">
                  <th scope="col" className="px-3 py-2.5 sm:px-4 text-left font-normal">Line</th>
                  <th scope="col" className="px-3 py-2.5 sm:px-4 text-right font-normal">Estimated</th>
                  <th scope="col" className="px-3 py-2.5 sm:px-4 text-right font-normal">Actual</th>
                </tr>
              </thead>
              <tbody>
                {COST_ROWS.map((r) => {
                  const strong = r.key === "net" || r.key === "gross";
                  const show = (costs: Costs | null) => {
                    if (!costs) return <span className="text-muted">n/a</span>;
                    const raw = r.sign ? (-BigInt(costs[r.key])).toString() : costs[r.key];
                    return units(raw, qd, r.shown ?? 2);
                  };
                  return (
                    <tr key={r.key} className={`border-b border-border last:border-b-0 ${strong ? "bg-surface-raised" : ""}`}>
                      <th scope="row" className={`px-3 py-2.5 sm:px-4 text-left font-normal ${strong ? "text-text" : "text-muted"}`}>
                        {r.label}
                      </th>
                      <td className="px-3 py-2.5 sm:px-4 text-right font-mono tabular">{show(c.costs.estimated)}</td>
                      <td className="px-3 py-2.5 sm:px-4 text-right font-mono tabular">{show(c.costs.actual)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!c.costs.actual ? (
            <p className="border-t border-border px-4 py-3 text-xs text-muted">Actual costs exist only when both legs confirm.</p>
          ) : null}
        </Panel>
      ) : null}

      {c.execution ? (
        <Panel title="Execution" meta={<span className="font-mono text-xs text-muted">gap after {bps(c.execution.gapAfterBps)}</span>}>
          <ul className="divide-y divide-border">
            {c.execution.legs.map((l) => {
              const stockLeg = l.side === "SELL";
              const inDec = stockLeg ? 18 : qd;
              const outDec = stockLeg ? qd : 18;
              const status = l.status === "CONFIRMED" ? "pass" : l.status === "NOT_SENT" ? "pending" : "rejected";
              const link = txUrl(l.chainId, l.txHash);
              return (
                <li key={`${l.side}-${l.attempt}`} className="grid gap-3 px-5 py-4 text-sm sm:grid-cols-[10rem_1fr_auto]">
                  <div>
                    <p className="font-medium">
                      {l.side === "BUY" ? "Buy" : "Sell"} · attempt {l.attempt}
                    </p>
                    <p className="text-muted">{chainName(l.chainId)}</p>
                  </div>
                  <div className="font-mono text-xs text-muted">
                    <p>
                      in {units(l.amountIn, inDec)} {stockLeg ? traded : qs} → out {units(l.amountOut ?? l.quotedAmountOut, outDec)} {stockLeg ? qs : traded}
                      {l.amountOut ? "" : " (quoted)"}
                    </p>
                    {l.revertReason ? <p className="mt-1 text-danger">revert: {l.revertReason}</p> : null}
                    <p className="mt-1">
                      {link ? (
                        <a href={link} className="inline-flex min-h-11 items-center gap-1 text-primary underline-offset-4 hover:underline">
                          View transaction <ArrowUpRight aria-hidden="true" size={12} />
                        </a>
                      ) : l.status === "NOT_SENT" ? (
                        "Not sent: dry run simulated this leg"
                      ) : (
                        "No transaction hash recorded"
                      )}
                    </p>
                  </div>
                  <StatusIndicator status={status} label={l.status.replace("_", " ").toLowerCase()} />
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-[2fr_1fr]">
        {c.inventory.before.length > 0 ? (
          <Panel title="Inventory" meta={<span className="font-mono text-xs text-muted">{traded ? `${qs} and ${traded}` : qs}</span>}>
            {/* phones: per chain, each asset as before → after */}
            <ul aria-label="Bot balances per chain before and after the cycle" className="sm:hidden">
              {c.inventory.before.map((b) => {
                const a = c.inventory.after?.find((x) => x.chainId === b.chainId);
                return (
                  <li key={b.chainId} className="border-b border-border px-4 py-3 last:border-b-0">
                    <p>{chainName(b.chainId)}</p>
                    <p className="mt-1 font-mono text-xs tabular">
                      <span className="text-muted">{qs} </span>
                      {units(b.quote, qd)} → {a ? units(a.quote, qd) : <span className="text-muted">n/a</span>}
                    </p>
                    {traded ? (
                      <p className="font-mono text-xs tabular">
                        <span className="text-muted">{traded} </span>
                        {units(b.stocks[traded] ?? null, 18, 4)} → {a ? units(a.stocks[traded] ?? null, 18, 4) : <span className="text-muted">n/a</span>}
                      </p>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full min-w-[30rem] text-sm">
                <caption className="sr-only">Bot balances per chain before and after the cycle</caption>
                <thead>
                  <tr className="border-b border-border font-mono text-xs text-muted">
                    <th scope="col" className="px-4 py-2.5 text-left font-normal">Chain</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">{qs} Before</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">{qs} After</th>
                    {traded ? <th scope="col" className="px-4 py-2.5 text-right font-normal">{traded} Before</th> : null}
                    {traded ? <th scope="col" className="px-4 py-2.5 text-right font-normal">{traded} After</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {c.inventory.before.map((b) => {
                    const a = c.inventory.after?.find((x) => x.chainId === b.chainId);
                    return (
                      <tr key={b.chainId} className="border-b border-border last:border-b-0">
                        <th scope="row" className="px-4 py-2.5 text-left font-normal">{chainName(b.chainId)}</th>
                        <td className="px-4 py-2.5 text-right font-mono tabular">{units(b.quote, qd)}</td>
                        <td className="px-4 py-2.5 text-right font-mono tabular">{a ? units(a.quote, qd) : <span className="text-muted">n/a</span>}</td>
                        {traded ? <td className="px-4 py-2.5 text-right font-mono tabular">{units(b.stocks[traded] ?? null, 18, 4)}</td> : null}
                        {traded ? (
                          <td className="px-4 py-2.5 text-right font-mono tabular">{a ? units(a.stocks[traded] ?? null, 18, 4) : <span className="text-muted">n/a</span>}</td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        ) : null}

        <Panel title="Timings">
          <dl className="divide-y divide-border px-5 text-sm">
            <Row k="Monitor" v={ms(c.timings.monitorMs)} mono />
            <Row k="Strategy" v={ms(c.timings.strategyMs)} mono />
            <Row k="Risk" v={ms(c.timings.riskMs)} mono />
            <Row k="Execution" v={ms(c.timings.executionMs)} mono />
          </dl>
        </Panel>
      </div>
    </div>
  );
}

function Row({ k, v, mono = false }: { k: string; v: string; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[8rem_1fr] gap-4 py-2.5">
      <dt className="text-muted">{k}</dt>
      <dd className={`min-w-0 break-words text-text ${mono ? "font-mono tabular" : ""}`}>{v}</dd>
    </div>
  );
}
