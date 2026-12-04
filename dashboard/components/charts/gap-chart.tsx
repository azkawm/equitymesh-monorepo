"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { GapEvent, GapSeries } from "@/lib/data";

// Gap over time, one small multiple per stock on a shared scale. The question it
// answers: did the bot act when the gap was wide, and was the market quiet otherwise?
//
// Colors (validated with the dataviz palette script against #0d0d0e): the line is
// neutral gray so it never competes with the status markers; markers are status
// colors with distinct shapes (circle / cross / triangle) as the secondary encoding.

const Y_MAX_BPS = 250; // shared scale; higher values pin to the top edge with their value labeled
const PLOT_H = 132;
const AXIS_H = 22;
const M = { left: 40, right: 46, top: 10 };

const LINE = "#a1a1a6";
const GRID = "#26262a";
const FLOOR = "#8a8a92";
const SURFACE = "#0d0d0e";
const EVENT_STYLE: Record<GapEvent, { color: string; label: string }> = {
  EXECUTED: { color: "#57d6a0", label: "Executed" },
  SIMULATED: { color: "#57d6a0", label: "Simulated (dry run)" },
  REJECTED: { color: "#f27782", label: "Rejected" },
  PARTIAL: { color: "#f2bc65", label: "Partial" },
};

const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const hhmm = (t: number) => new Date(t).toISOString().slice(11, 16);
const hhmmss = (t: number) => new Date(t).toISOString().slice(11, 19);

export function EventMarker({ event, x, y }: { event: GapEvent; x: number; y: number }) {
  const c = EVENT_STYLE[event].color;
  if (event === "EXECUTED") return <circle cx={x} cy={y} r={4.5} fill={c} stroke={SURFACE} strokeWidth={2} />;
  // approved but never sent: same hue as executed, hollow, so shape alone tells them apart
  if (event === "SIMULATED")
    return (
      <g>
        <circle cx={x} cy={y} r={5.5} fill={SURFACE} />
        <circle cx={x} cy={y} r={4} fill="none" stroke={c} strokeWidth={2} />
      </g>
    );
  if (event === "PARTIAL")
    return <path d={`M${x} ${y - 5.5} L${x + 5.5} ${y + 4.5} L${x - 5.5} ${y + 4.5} Z`} fill={c} stroke={SURFACE} strokeWidth={2} strokeLinejoin="round" />;
  return (
    <g stroke={c} strokeWidth={2.25} strokeLinecap="round">
      <path d={`M${x - 4.5} ${y - 4.5} L${x + 4.5} ${y + 4.5} M${x + 4.5} ${y - 4.5} L${x - 4.5} ${y + 4.5}`} />
    </g>
  );
}

export function GapLegend({ floorBps }: { floorBps: number }) {
  return (
    <ul className="flex flex-wrap items-center gap-x-5 gap-y-2 font-mono text-xs text-muted" aria-label="Chart legend">
      <li className="flex items-center gap-2">
        <svg width="18" height="10" aria-hidden="true">
          <path d="M1 5 H17" stroke={LINE} strokeWidth={2} strokeLinecap="round" />
        </svg>
        Gap, richest vs cheapest venue
      </li>
      <li className="flex items-center gap-2">
        <svg width="18" height="10" aria-hidden="true">
          <path d="M1 5 H17" stroke={FLOOR} strokeWidth={1} />
        </svg>
        LP fees, round trip ({pct(floorBps)})
      </li>
      {(Object.keys(EVENT_STYLE) as GapEvent[]).map((e) => (
        <li key={e} className="flex items-center gap-2">
          <svg width="14" height="14" aria-hidden="true">
            <EventMarker event={e} x={7} y={7} />
          </svg>
          {EVENT_STYLE[e].label}
        </li>
      ))}
    </ul>
  );
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

export function GapPanel({ series, floorBps, domain }: { series: GapSeries; floorBps: number; domain: [number, number] }) {
  const [boxRef, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const pts = series.points;
  const w = Math.max(width, 240);
  const plotW = w - M.left - M.right;
  const x = (t: number) => M.left + ((t - domain[0]) / (domain[1] - domain[0])) * plotW;
  const y = (bps: number) => M.top + PLOT_H - (Math.min(bps, Y_MAX_BPS) / Y_MAX_BPS) * PLOT_H;

  // Break the line where the gap is unknown (price API failure) instead of bridging it.
  let d = "";
  let pen = false;
  for (const p of pts) {
    if (p.gapBps === null) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${x(p.t).toFixed(1)} ${y(p.gapBps).toFixed(1)}`;
    pen = true;
  }

  const known = pts.filter((p) => p.gapBps !== null);
  const last = known.at(-1);
  const max = known.reduce((a, b) => (b.gapBps! > a.gapBps! ? b : a), known[0]);
  const above = known.filter((p) => p.gapBps! >= floorBps).length;
  const events = pts.filter((p) => p.event && p.gapBps !== null);
  const ticks = [];
  for (let t = Math.ceil(domain[0] / 900_000) * 900_000; t <= domain[1]; t += 900_000) ticks.push(t);

  const nearest = (px: number) => {
    let best = 0;
    for (let i = 1; i < pts.length; i++) if (Math.abs(x(pts[i].t) - px) < Math.abs(x(pts[best].t) - px)) best = i;
    return best;
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const i = active ?? pts.length - 1;
    const step = e.shiftKey ? 20 : 1;
    if (e.key === "ArrowLeft") setActive(Math.max(0, i - step));
    else if (e.key === "ArrowRight") setActive(Math.min(pts.length - 1, i + step));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(pts.length - 1);
    else if (e.key === "Escape") setActive(null);
    else return;
    e.preventDefault();
  };

  const a = active === null ? null : pts[active];
  // tooltip rides beside the crosshair inside the plot, flipping left near the right edge,
  // so it never covers the panel's title line
  const TIP_W = 168;
  const tipLeft = a ? (x(a.t) + 12 + TIP_W > w ? x(a.t) - 12 - TIP_W : x(a.t) + 12) : 0;

  return (
    <figure className="m-0 min-w-0">
      <figcaption className="mb-2 flex items-baseline justify-between gap-3">
        <span className="font-mono text-sm font-medium text-text">{series.ticker}</span>
        <span className="font-mono text-xs text-muted tabular">
          max {max ? pct(max.gapBps!) : "n/a"} · {above} of {known.length} cycles at or above fees
        </span>
      </figcaption>

      <div
        ref={boxRef}
        tabIndex={0}
        role="group"
        aria-label={`${series.ticker} gap over time. Latest ${last ? pct(last.gapBps!) : "n/a"}, maximum ${max ? pct(max.gapBps!) : "n/a"}. Use left and right arrow keys to read cycles.`}
        onKeyDown={onKey}
        onBlur={() => setActive(null)}
        className="relative rounded-[4px] outline-offset-2"
        onPointerLeave={() => setActive(null)}
      >
        {width > 0 ? (
          <svg width={w} height={M.top + PLOT_H + AXIS_H} className="block" aria-hidden="true">
            {/* grid: 0, 1%, 2% */}
            {[0, 100, 200].map((g) => (
              <g key={g}>
                <line x1={M.left} x2={w - M.right} y1={y(g)} y2={y(g)} stroke={GRID} strokeWidth={1} />
                <text x={M.left - 8} y={y(g) + 3.5} textAnchor="end" fontSize={10} fill="#a1a1a6" fontFamily="var(--font-mono)">
                  {g / 100}%
                </text>
              </g>
            ))}
            {ticks.map((t) => (
              <text key={t} x={x(t)} y={M.top + PLOT_H + 16} textAnchor="middle" fontSize={10} fill="#a1a1a6" fontFamily="var(--font-mono)">
                {hhmm(t)}
              </text>
            ))}

            {/* fee floor */}
            <line x1={M.left} x2={w - M.right} y1={y(floorBps)} y2={y(floorBps)} stroke={FLOOR} strokeWidth={1} />

            <path d={d} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />

            {/* endpoint label: the one value printed on the chart */}
            {last ? (
              <text x={x(last.t) + 8} y={y(last.gapBps!) + 3.5} fontSize={10} fill="#f5f5f4" fontFamily="var(--font-mono)">
                {pct(last.gapBps!)}
              </text>
            ) : null}

            {/* crosshair */}
            {a ? (
              <g>
                <line x1={x(a.t)} x2={x(a.t)} y1={M.top} y2={M.top + PLOT_H} stroke="#6b6b73" strokeWidth={1} />
                {a.gapBps !== null ? <circle cx={x(a.t)} cy={y(a.gapBps)} r={4} fill={LINE} stroke={SURFACE} strokeWidth={2} /> : null}
              </g>
            ) : null}

            {/* pointer layer: snaps to the nearest cycle on x */}
            <rect
              x={M.left}
              y={M.top}
              width={plotW}
              height={PLOT_H}
              fill="transparent"
              onPointerMove={(e) => {
                const r = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                setActive(nearest(e.clientX - r.left));
              }}
            />
          </svg>
        ) : (
          <div style={{ height: M.top + PLOT_H + AXIS_H }} />
        )}

        {/* event markers are links to their cycle; HTML anchors give a real 24px hit area and focus */}
        {width > 0
          ? events.map((p) => {
              const clipped = p.gapBps! > Y_MAX_BPS;
              return (
                <Link
                  key={p.cycleId}
                  href={`/cycles/${p.cycleId}`}
                  aria-label={`${series.ticker} ${EVENT_STYLE[p.event!].label.toLowerCase()} at ${hhmmss(p.t)} UTC, gap ${pct(p.gapBps!)}. Open cycle.`}
                  className="absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-signal"
                  style={{ left: x(p.t), top: y(p.gapBps!) }}
                >
                  <svg width="14" height="14" aria-hidden="true">
                    <EventMarker event={p.event!} x={7} y={7} />
                  </svg>
                  {clipped ? (
                    <span className="pointer-events-none absolute left-1/2 top-full -translate-x-1/2 font-mono text-[10px] text-text">
                      ↑{pct(p.gapBps!)}
                    </span>
                  ) : null}
                </Link>
              );
            })
          : null}

        {a ? (
          <div
            role="status"
            className="pointer-events-none absolute z-10 w-[168px] rounded-[4px] border border-border-strong bg-surface-raised px-3 py-2 text-xs shadow-lg"
            style={{ left: Math.max(0, tipLeft), top: M.top }}
          >
            <p className="font-mono text-sm font-medium text-text tabular">{a.gapBps === null ? "no price" : pct(a.gapBps)}</p>
            <p className="font-mono text-muted tabular">
              {series.ticker} · {hhmmss(a.t)} UTC
            </p>
            {a.event ? <p className="mt-1 text-text">{EVENT_STYLE[a.event].label}</p> : null}
          </div>
        ) : null}
      </div>
    </figure>
  );
}
