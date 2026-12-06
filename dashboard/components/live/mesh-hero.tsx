"use client";

import Link from "next/link";
import { useState, type CSSProperties } from "react";
import { chainColor, shortChain } from "@/lib/chain-colors";
import { lanePercent, meshRange, type MeshStock } from "@/lib/mesh";
import { Flash } from "./flash";

// The product in one picture: the same stock on every chain, how far each pool sits from the
// reference price, and the gap between the cheapest and the richest pool. Dots glide when a price
// moves (a noise push opens the gap, the bot's trade closes it); a trade sends a pulse from the
// chain it bought on to the chain it sold on. Every number is also printed, so nothing depends on
// position or color alone. The gap that matters is pool against pool (cheapest vs richest), not a
// pool against the reference: when it is open the two ends are ringed and marked buy / sell by their price.

const LANE_H = 30;
const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const signedPct = (bps: number) => `${bps > 0 ? "+" : bps < 0 ? "−" : ""}${(Math.abs(bps) / 100).toFixed(2)}%`;
const money = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

function StockCard({ s, range, simulated }: { s: MeshStock; range: number; simulated: boolean }) {
  // a new trade for this stock since the last render -> pulse once (never on first load)
  const tradeId = s.lastTrade?.cycleId ?? null;
  const [seen, setSeen] = useState(tradeId);
  const [pulse, setPulse] = useState(0);
  if (seen !== tradeId) {
    setSeen(tradeId);
    if (tradeId) setPulse(pulse + 1);
  }

  const open = s.gapBps !== null && s.gapBps > s.floorBps;
  const lanes = s.venues;
  const xs = lanes.map((v) => lanePercent(v.devBps, range));
  // where the bot would buy (cheapest pool) and sell (richest), shown only when the gap is worth trading
  const prices = lanes.map((v) => v.price);
  // the scale row reserves the price column's width with this card's widest price, so it lines up with the rail
  const widest = lanes.map((v) => money(v.price)).reduce((a, b) => (b.length > a.length ? b : a), "");
  const cheap = open ? prices.indexOf(Math.min(...prices)) : -1;
  const rich = open ? prices.indexOf(Math.max(...prices)) : -1;
  const lo = Math.min(...xs);
  const hi = Math.max(...xs);
  const laneOf = (chainId: number) => lanes.findIndex((v) => v.chainId === chainId);
  const buy = s.lastTrade ? laneOf(s.lastTrade.buyChainId) : -1;
  const sell = s.lastTrade ? laneOf(s.lastTrade.sellChainId) : -1;
  const comet =
    pulse > 0 && buy >= 0 && sell >= 0
      ? ({
          "--x0": `${xs[buy]}%`,
          "--y0": `${buy * LANE_H + LANE_H / 2}px`,
          "--x1": `${xs[sell]}%`,
          "--y1": `${sell * LANE_H + LANE_H / 2}px`,
        } as CSSProperties)
      : null;

  return (
    <li className={`raised glide relative min-w-0 rounded-md border bg-surface p-4 sm:p-5 ${open ? "border-warning/60" : "border-border"}`}>
      {pulse > 0 ? <span key={pulse} aria-hidden="true" className="card-pulse pointer-events-none absolute inset-0 rounded-md" /> : null}
      <div className="flex items-start justify-between gap-4">
        <div>
          <Link href={`/markets?ticker=${s.ticker}`} className="inline-flex min-h-11 items-center text-2xl font-semibold tracking-[-0.03em] underline-offset-4 hover:underline">
            {s.ticker}
          </Link>
          <p className="-mt-1 font-mono text-xs text-muted tabular">
            {s.reference === null ? "no reference price" : `ref ${money(s.reference)}`}
            {s.reference !== null && simulated ? " · simulated" : null}
          </p>
        </div>
        <div className="text-right">
          <p className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted">Gap</p>
          <p className={`font-mono text-2xl font-medium tabular ${open ? "text-warning" : "text-text"}`}>
            <Flash value={String(s.gapBps)} compare={s.gapBps ?? undefined}>
              {s.gapBps === null ? "n/a" : pct(s.gapBps)}
            </Flash>
          </p>
          <p className={`font-mono text-[0.6875rem] ${open ? "text-warning" : "text-muted"}`}>
            {s.gapBps === null ? "" : open ? `${pct(s.gapBps - s.floorBps)} over the ${pct(s.floorBps)} fees` : `within the ${pct(s.floorBps)} fees: nothing to earn`}
          </p>
        </div>
      </div>

      {/* below 1024 px the % column goes (the rail shows it), so the rail keeps room */}
      <div className="mt-4 grid grid-cols-[4.75rem_minmax(0,1fr)_auto] gap-x-3 sm:grid-cols-[5.25rem_minmax(0,1fr)_auto]">
        <ul aria-hidden="true">
          {lanes.map((v) => (
            <li key={v.chainId} className="flex items-center gap-1.5 font-mono text-xs text-muted" style={{ height: LANE_H }}>
              <span className="size-2 shrink-0 rounded-full" style={{ background: chainColor(v.chainId) }} />
              <span className="truncate">{shortChain(v.name)}</span>
            </li>
          ))}
        </ul>

        {/* the rail: reference in the middle, +/-5% at the edges */}
        <div aria-hidden="true" className="relative" style={{ height: lanes.length * LANE_H }}>
          {lanes.map((v, i) => (
            <span key={v.chainId} className="absolute inset-x-0 h-px bg-border" style={{ top: i * LANE_H + LANE_H / 2 }} />
          ))}
          <span className="absolute inset-y-0 left-1/2 w-px bg-border-strong/70" />
          <span
            className={`glide absolute inset-y-1 rounded-[3px] border ${open ? "border-warning/60 bg-warning/15" : "border-transparent bg-text/[0.06]"}`}
            style={{ left: `${lo}%`, width: `${Math.max(hi - lo, 0.6)}%` }}
          />
          {lanes.map((v, i) => (
            <span
              key={v.chainId}
              className={`glide absolute size-3 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ${i === cheap || i === rich ? "ring-warning" : "ring-surface"}`}
              style={{ left: `${xs[i]}%`, top: i * LANE_H + LANE_H / 2, background: chainColor(v.chainId) }}
            />
          ))}
          {comet ? <span key={pulse} className="trade-comet absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-success shadow-[0_0_12px_2px_var(--color-success)]" style={comet} /> : null}
        </div>

        <ul aria-hidden="true">
          {lanes.map((v, i) => (
            <li key={v.chainId} className="flex items-center justify-end gap-2 whitespace-nowrap font-mono text-xs tabular" style={{ height: LANE_H }}>
              {/* the two ends of an open gap: where the bot buys (cheapest) and sells (richest) */}
              {open ? <span className="w-7 text-right text-[0.625rem] uppercase text-warning">{i === cheap ? "buy" : i === rich ? "sell" : ""}</span> : null}
              <Flash value={v.price.toFixed(2)} compare={v.price}>
                {money(v.price)}
              </Flash>
              <span className="hidden w-[3.4rem] text-right text-muted lg:inline">{v.devBps === null ? "" : signedPct(v.devBps)}</span>
            </li>
          ))}
        </ul>
      </div>
      <p aria-hidden="true" className="mt-1 grid grid-cols-[4.75rem_minmax(0,1fr)_auto] gap-x-3 font-mono text-[0.625rem] text-muted sm:grid-cols-[5.25rem_minmax(0,1fr)_auto]">
        <span />
        <span className="flex justify-between">
          <span>−{range / 100}%</span>
          <span>ref</span>
          <span>+{range / 100}%</span>
        </span>
        {/* same width as the price column above, so the scale lines up with the rail */}
        <span className="invisible flex gap-2 whitespace-nowrap text-xs">
          {open ? <span className="w-7" /> : null}
          {widest}
          <span className="hidden w-[3.4rem] lg:inline" />
        </span>
      </p>

      {/* the same facts as text, for screen readers */}
      <p className="sr-only">
        {s.ticker}: gap {s.gapBps === null ? "unknown" : `${pct(s.gapBps)}, ${open ? `worth trading: buy on ${lanes[cheap]!.name}, sell on ${lanes[rich]!.name}` : "within the fees"}`}. {lanes.map((v) => `${v.name} ${money(v.price)}${v.devBps === null ? "" : ` (${signedPct(v.devBps)} vs reference)`}`).join(", ")}.
      </p>

      <p className="mt-3 border-t border-border pt-3 font-mono text-xs text-muted">
        {s.unreadable.length > 0 ? <span className="text-warning">not read this cycle: {s.unreadable.join(", ")} · </span> : null}
        {s.lastTrade ? (
          <Link href={`/cycles/${s.lastTrade.cycleId}`} className="underline-offset-4 hover:text-text hover:underline">
            <span className="text-text">{s.lastTrade.live ? "Last trade" : "Last dry run"}</span> {s.lastTrade.agoText}: bought {s.lastTrade.buyName} → sold {s.lastTrade.sellName}
            {s.lastTrade.net === null ? "" : <span className={s.lastTrade.net < 0 ? "text-danger" : "text-success"}> {s.lastTrade.net > 0 ? "+" : ""}{money(s.lastTrade.net)} mUSDT</span>}
          </Link>
        ) : (
          "No trade yet"
        )}
      </p>
    </li>
  );
}

export function MeshHero({ stocks, simulated = false }: { stocks: MeshStock[]; simulated?: boolean }) {
  // one range for every card, so the cards can be compared with each other
  const range = meshRange(stocks);
  return (
    <ul aria-label="Each stock across its chains" className="grid gap-4 md:grid-cols-2">
      {stocks.map((s) => (
        <StockCard key={s.ticker} s={s} range={range} simulated={simulated} />
      ))}
    </ul>
  );
}
