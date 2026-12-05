"use client";

import { useState, type KeyboardEvent } from "react";
import { hhmmOrDate, ticksFor, useWidth } from "./axis";

// Pool price per chain (close of each /api/prices/pools candle) against the reference price
// (/api/prices/reference). Chain colors are categorical, validated with the dataviz palette
// script against #0d0d0e, all four as one palette over all pairs (CVD ΔE ≥ 8.6, normal ΔE ≥ 18.4,
// contrast ≥ 3:1). The reference is a thinner neutral line, named in the legend and the tooltip,
// so it never relies on its gray.

export const CHAIN_COLOR: Record<number, string> = { 84532: "#548cff", 1301: "#d95926", 11155111: "#199e70", 296: "#c24fa8" };
// only for a chain not in the list above: not validated against the others, the legend names it
const FALLBACK = "#9085e9";
const REF = "#a1a1a6";
const GRID = "#26262a";
const SURFACE = "#0d0d0e";
const PLOT_H = 180;
const AXIS_H = 22;
const M = { left: 56, right: 16, top: 12 };

export type PriceSeries = { chainId: number; name: string; points: { t: number; price: number }[] };

const fmt = (p: number) => p.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function PriceChart({ series, reference, domain, label }: { series: PriceSeries[]; reference: { t: number; price: number }[]; domain: [number, number]; label: string }) {
  const [boxRef, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const w = Math.max(width, 260);
  const plotW = w - M.left - M.right;

  const all = [...series.flatMap((s) => s.points.map((p) => p.price)), ...reference.map((r) => r.price)];
  let lo = all.length ? Math.min(...all) : 0;
  let hi = all.length ? Math.max(...all) : 1;
  const pad = Math.max((hi - lo) * 0.15, hi * 0.002); // a flat market still gets a readable band
  lo -= pad;
  hi += pad;
  const x = (t: number) => M.left + ((t - domain[0]) / Math.max(1, domain[1] - domain[0])) * plotW;
  const y = (p: number) => M.top + PLOT_H - ((p - lo) / (hi - lo)) * PLOT_H;
  const path = (pts: { t: number; price: number }[], step: boolean) =>
    pts
      .map((p, i) => {
        if (i === 0) return `M${x(p.t).toFixed(1)} ${y(p.price).toFixed(1)}`;
        // reference observations hold until the next one: draw as steps
        return step ? `H${x(p.t).toFixed(1)}V${y(p.price).toFixed(1)}` : `L${x(p.t).toFixed(1)} ${y(p.price).toFixed(1)}`;
      })
      .join("");

  const ticks = ticksFor(domain);
  const yTicks = [lo, (lo + hi) / 2, hi];
  // equal prices draw on top of each other: say so, so a single visible line is not misread
  const lastPrices = series.flatMap((s) => (s.points.length ? [s.points[s.points.length - 1].price] : []));
  const level = lastPrices.length > 1 && Math.max(...lastPrices) - Math.min(...lastPrices) < Math.max(...lastPrices) * 0.0001;
  const times = series[0]?.points.map((p) => p.t) ?? [];
  const at = <T extends { t: number }>(pts: T[], t: number) => {
    let best: T | undefined;
    for (const p of pts) if (p.t <= t) best = p;
    return best;
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (times.length === 0) return;
    const i = active ?? times.length - 1;
    const step = e.shiftKey ? 20 : 1;
    if (e.key === "ArrowLeft") setActive(Math.max(0, i - step));
    else if (e.key === "ArrowRight") setActive(Math.min(times.length - 1, i + step));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(times.length - 1);
    else if (e.key === "Escape") setActive(null);
    else return;
    e.preventDefault();
  };

  const t = active === null ? null : times[active];
  const TIP_W = 200;
  const tipLeft = t === null ? 0 : x(t) + 12 + TIP_W > w ? x(t) - 12 - TIP_W : x(t) + 12;

  return (
    <div>
      <ul className="mb-3 flex flex-wrap gap-x-5 gap-y-2 font-mono text-xs text-muted" aria-label="Chart legend">
        {series.map((s) => (
          <li key={s.chainId} className="flex items-center gap-2">
            <svg width="18" height="10" aria-hidden="true">
              <path d="M1 5 H17" stroke={CHAIN_COLOR[s.chainId] ?? FALLBACK} strokeWidth={2} strokeLinecap="round" />
            </svg>
            {s.name}
          </li>
        ))}
        <li className="flex items-center gap-2">
          <svg width="18" height="10" aria-hidden="true">
            <path d="M1 5 H17" stroke={REF} strokeWidth={1} />
          </svg>
          Reference price
        </li>
        {level ? <li className="text-text">All chains at the same price now: the lines overlap.</li> : null}
      </ul>

      <div
        ref={boxRef}
        tabIndex={0}
        role="group"
        aria-label={`${label}. Use left and right arrow keys to read prices.`}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
        onPointerLeave={() => setActive(null)}
        className="relative rounded-[4px] outline-offset-2"
      >
        {width > 0 ? (
          <svg width={w} height={M.top + PLOT_H + AXIS_H} className="block" aria-hidden="true">
            {yTicks.map((v, i) => (
              <g key={i}>
                <line x1={M.left} x2={w - M.right} y1={y(v)} y2={y(v)} stroke={GRID} strokeWidth={1} />
                <text x={M.left - 8} y={y(v) + 3.5} textAnchor="end" fontSize={10} fill="#a1a1a6" fontFamily="var(--font-mono)">
                  {fmt(v)}
                </text>
              </g>
            ))}
            {ticks.map((tk) => (
              <text key={tk} x={x(tk)} y={M.top + PLOT_H + 16} textAnchor="middle" fontSize={10} fill="#a1a1a6" fontFamily="var(--font-mono)">
                {hhmmOrDate(tk, domain)}
              </text>
            ))}
            {reference.length > 0 ? <path d={path(reference, true)} fill="none" stroke={REF} strokeWidth={1} /> : null}
            {series.map((s) => (
              <path key={s.chainId} d={path(s.points, false)} fill="none" stroke={CHAIN_COLOR[s.chainId] ?? FALLBACK} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {t !== null ? (
              <g>
                <line x1={x(t)} x2={x(t)} y1={M.top} y2={M.top + PLOT_H} stroke="#6b6b73" strokeWidth={1} />
                {series.map((s) => {
                  const p = at(s.points, t);
                  return p ? <circle key={s.chainId} cx={x(t)} cy={y(p.price)} r={4} fill={CHAIN_COLOR[s.chainId] ?? FALLBACK} stroke={SURFACE} strokeWidth={2} /> : null;
                })}
              </g>
            ) : null}
            <rect
              x={M.left}
              y={M.top}
              width={plotW}
              height={PLOT_H}
              fill="transparent"
              onPointerMove={(e) => {
                if (times.length === 0) return;
                const r = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                const px = e.clientX - r.left;
                let best = 0;
                for (let i = 1; i < times.length; i++) if (Math.abs(x(times[i]) - px) < Math.abs(x(times[best]) - px)) best = i;
                setActive(best);
              }}
            />
          </svg>
        ) : (
          <div style={{ height: M.top + PLOT_H + AXIS_H }} />
        )}

        {t !== null ? (
          <div
            role="status"
            className="pointer-events-none absolute z-10 rounded-[4px] border border-border-strong bg-surface-raised px-3 py-2 text-xs shadow-lg"
            style={{ left: Math.max(0, tipLeft), top: M.top, width: TIP_W }}
          >
            <p className="mb-1 font-mono text-muted tabular">{new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC</p>
            <ul className="space-y-0.5">
              {series.map((s) => {
                const p = at(s.points, t);
                return (
                  <li key={s.chainId} className="flex items-center justify-between gap-3">
                    <span className="flex items-center gap-1.5 text-muted">
                      <span aria-hidden="true" className="inline-block h-0.5 w-3" style={{ background: CHAIN_COLOR[s.chainId] ?? FALLBACK }} />
                      {s.name}
                    </span>
                    <span className="font-mono font-medium text-text tabular">{p ? fmt(p.price) : "n/a"}</span>
                  </li>
                );
              })}
              <li className="flex items-center justify-between gap-3">
                <span className="flex items-center gap-1.5 text-muted">
                  <span aria-hidden="true" className="inline-block h-px w-3" style={{ background: REF }} />
                  Reference
                </span>
                <span className="font-mono font-medium text-text tabular">{(() => {
                  const r = at(reference, t);
                  return r ? fmt(r.price) : "n/a";
                })()}</span>
              </li>
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
