"use client";

import Link from "next/link";
import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { dateTimeUtc, usdt } from "@/lib/format";

export type NetBar = { cycleId: string; ticker: string | null; at: string; net: string };

const H = 96;
/** room above (and below) the bars for the marks on trades taller than the chart */
const MARK = 6;
const W = 6;
const GAP = 3;

/**
 * Realized net of the latest live trades, oldest to newest: up = profit (green), down = loss (red).
 * Hover, tap or the arrow keys show one trade; otherwise a summary. A few big trades would flatten the
 * rest, so heights stop at 4x the typical trade and taller bars get a small arrow.
 */
export function NetBars({ trades }: { trades: NetBar[] }) {
  const [active, setActive] = useState<number | null>(null);
  if (trades.length < 2) return null;

  const nets = trades.map((t) => Number(BigInt(t.net)) / 1e6);
  const sizes = nets.map(Math.abs).sort((a, b) => a - b);
  const median = sizes[Math.floor(sizes.length / 2)]!;
  const cap = Math.max(Math.min(sizes.at(-1)!, median * 4), 0.000001);
  const width = trades.length * (W + GAP) - GAP;
  const losses = nets.filter((v) => v < 0).length;
  // with no losses the baseline sits at the bottom, so profits get the full height
  const base = losses ? H / 2 : H - 1;
  const room = losses ? H / 2 - MARK : H - 1 - MARK;
  const total = trades.reduce((s, t) => s + BigInt(t.net), 0n);
  // how long these trades took, oldest to newest: the chart has no time axis
  const spanMin = Math.max(1, Math.round((Date.parse(trades.at(-1)!.at) - Date.parse(trades[0]!.at)) / 60_000));
  // "85 min", not "85m": next to money, "m" reads as million
  const span = spanMin < 90 ? `${spanMin} min` : spanMin < 48 * 60 ? `${Math.round(spanMin / 60)} h` : `${Math.round(spanMin / 1440)} days`;
  // one reference line at a round value (1, 2 or 5 x 10^n) just under the top, on the profit side
  // unless every trade lost; its label gives the bars a size without an axis
  const step = 10 ** Math.floor(Math.log10(cap));
  const ref = [5, 2, 1].map((m) => m * step).find((r) => r <= cap)!;
  const up = nets.some((v) => v >= 0);
  const refY = up ? base - (ref / cap) * room : base + (ref / cap) * room;

  const pick = (e: PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    setActive(Math.min(trades.length - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * trades.length))));
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const last = trades.length - 1;
    const next = { ArrowLeft: (active ?? last + 1) - 1, ArrowRight: (active ?? -1) + 1, Home: 0, End: last }[e.key];
    if (e.key === "Escape") setActive(null);
    else if (next !== undefined) {
      e.preventDefault();
      setActive(Math.min(last, Math.max(0, next)));
    }
  };
  const t = active === null ? null : trades[active]!;

  return (
    // leaving or tabbing out of the whole block (bars and readout) clears it, so the Open link stays reachable
    <div
      className="w-full"
      onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setActive(null)}
    >
      <div
        tabIndex={0}
        role="group"
        aria-label={`Realized net of the last ${trades.length} live trades. Arrow keys read one trade at a time.`}
        onPointerMove={pick}
        onPointerDown={pick}
        onKeyDown={onKey}
        className="relative cursor-crosshair touch-pan-y rounded-[2px]"
      >
        <svg viewBox={`0 0 ${width} ${H}`} preserveAspectRatio="none" width="100%" height={H} aria-hidden="true" className="block overflow-visible">
          <line x1={0} x2={width} y1={base} y2={base} stroke="var(--color-border)" strokeWidth={1} vectorEffect="non-scaling-stroke" />
          <line x1={0} x2={width} y1={refY} y2={refY} stroke="var(--color-border-strong)" strokeWidth={1} strokeDasharray="2 4" vectorEffect="non-scaling-stroke" />
          {nets.map((v, i) => {
            const clipped = Math.abs(v) > cap;
            const h = Math.max(2, (Math.min(Math.abs(v), cap) / cap) * room);
            const y = v >= 0 ? base - h : base;
            return (
              <g key={trades[i]!.cycleId} opacity={active === null || active === i ? 1 : 0.4}>
                <rect
                  className="pop-in"
                  style={{ animationDelay: `${i * 25}ms`, transformBox: "fill-box", transformOrigin: v >= 0 ? "bottom" : "top" }}
                  x={i * (W + GAP)}
                  y={y}
                  width={W}
                  height={h}
                  rx={1.5}
                  fill={v >= 0 ? "var(--color-success)" : "var(--color-danger)"}
                />
                {/* arrow: this trade is bigger than the chart shows */}
                {clipped ? (
                  <polygon
                    points={
                      v >= 0
                        ? `${i * (W + GAP) + 1},${y - 2} ${i * (W + GAP) + W - 1},${y - 2} ${i * (W + GAP) + W / 2},${y - MARK + 1}`
                        : `${i * (W + GAP) + 1},${y + h + 2} ${i * (W + GAP) + W - 1},${y + h + 2} ${i * (W + GAP) + W / 2},${y + h + MARK - 1}`
                    }
                    fill={v >= 0 ? "var(--color-success)" : "var(--color-danger)"}
                  />
                ) : null}
              </g>
            );
          })}
        </svg>
        {/* HTML, not SVG text: the chart is stretched to the card's width, which would stretch the letters */}
        <span
          aria-hidden="true"
          style={{ top: refY }}
          className="pointer-events-none absolute right-0 -translate-y-1/2 bg-surface pl-1.5 font-mono text-[0.625rem] leading-none text-muted tabular"
        >
          {up ? "" : "-"}
          {ref.toLocaleString("en-US", { maximumFractionDigits: 2 })} mUSDT
        </span>
      </div>
      {/* one line: the summary, or the trade under the pointer */}
      <p aria-live="polite" className="mt-2 flex min-h-4 flex-wrap justify-between gap-x-4 font-mono text-[0.6875rem] leading-4 text-muted tabular">
        {t ? (
          <>
            <span>
              <span className={BigInt(t.net) < 0n ? "text-danger" : "text-success"}>{usdt(t.net, true)}</span> · {t.ticker ?? "n/a"} · {dateTimeUtc(t.at)}
            </span>
            <Link href={`/cycles/${t.cycleId}`} className="relative text-primary underline-offset-4 after:absolute after:-inset-x-2 after:-inset-y-3.5 after:content-[''] hover:underline">
              Open cycle
            </Link>
          </>
        ) : (
          <>
            <span className="uppercase tracking-[0.06em]">
              Last {trades.length} trades · {span}
            </span>
            <span>
              {usdt(total.toString(), true)} · {losses === 0 ? "no losses" : <span className="text-danger">{`${losses} loss${losses === 1 ? "" : "es"}`}</span>}
            </span>
          </>
        )}
      </p>
    </div>
  );
}
