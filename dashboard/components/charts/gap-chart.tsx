"use client";

import Link from "next/link";
import { useState, type KeyboardEvent } from "react";
import { hhmmOrDate, ticksFor, useWidth } from "./axis";

// Did the bot act when the cross-chain gap was wide? Gray line so the status markers stand out;
// each marker has its own shape too, so color is never the only cue.

export type GapEvent = "EXECUTED" | "SIMULATED" | "REJECTED" | "PARTIAL";
export type GapPoint = { t: number; gapBps: number | null; note?: string };
export type GapMarker = { t: number; gapBps: number; event: GapEvent; cycleId: string };

const PLOT_H = 180;
const AXIS_H = 22;
const M = { left: 44, right: 52, top: 12 };

const LINE = "#A1A1AA";
const GRID = "#26262a";
const FLOOR = "#8a8a92";
const SURFACE = "#111113";
const EVENT_STYLE: Record<GapEvent, { color: string; label: string }> = {
  EXECUTED: { color: "#57d6a0", label: "Executed" },
  SIMULATED: { color: "#57d6a0", label: "Simulated (dry run)" },
  REJECTED: { color: "#f27782", label: "Rejected" },
  PARTIAL: { color: "#f2bc65", label: "Partial" },
};

const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
const hhmmss = (t: number) => new Date(t).toISOString().slice(11, 19);

export function EventMarker({ event, x, y }: { event: GapEvent; x: number; y: number }) {
  const c = EVENT_STYLE[event].color;
  if (event === "EXECUTED") return <circle cx={x} cy={y} r={4.5} fill={c} stroke={SURFACE} strokeWidth={2} />;
  // approved but never sent: same hue as executed, hollow, so shape alone tells them apart. The
  // ring is wider than the filled dot, so a dry run and the live trade right after it show as a
  // dot inside a ring instead of one hiding the other.
  if (event === "SIMULATED") return <circle cx={x} cy={y} r={6.5} fill="none" stroke={c} strokeWidth={2} />;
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
        Gap, richest vs cheapest pool
      </li>
      <li className="flex items-center gap-2">
        <svg width="18" height="10" aria-hidden="true">
          <path d="M1 5 H17" stroke={FLOOR} strokeWidth={1} />
        </svg>
        LP fees, round trip ({pct(floorBps)})
      </li>
      {(Object.keys(EVENT_STYLE) as GapEvent[]).map((e) => (
        <li key={e} className="flex items-center gap-2">
          <svg width="18" height="18" aria-hidden="true">
            <EventMarker event={e} x={9} y={9} />
          </svg>
          {EVENT_STYLE[e].label}
        </li>
      ))}
    </ul>
  );
}

export function GapChart({
  label,
  points,
  markers,
  floorBps,
  domain,
}: {
  label: string;
  points: GapPoint[];
  markers: GapMarker[];
  floorBps: number;
  domain: [number, number];
}) {
  const [boxRef, width] = useWidth<HTMLDivElement>();
  const [active, setActive] = useState<number | null>(null);
  const w = Math.max(width, 260);
  const plotW = w - M.left - M.right;
  // scale: at least 1% so a quiet market reads as quiet next to the 0.60% fee line
  const known = points.flatMap((p) => (p.gapBps === null ? [] : [p.gapBps]));
  const peak = Math.max(0, ...known, ...markers.map((m) => m.gapBps));
  const yMax = Math.max(100, Math.ceil((peak * 1.15) / 50) * 50);
  const x = (t: number) => M.left + ((t - domain[0]) / Math.max(1, domain[1] - domain[0])) * plotW;
  const y = (bps: number) => M.top + PLOT_H - (Math.min(bps, yMax) / yMax) * PLOT_H;
  // round gridlines: every 0.5% up to 2.5%, every 1% up to 5%, then every 2.5%
  const gStep = yMax <= 250 ? 50 : yMax <= 500 ? 100 : 250;
  const grid = Array.from({ length: Math.floor(yMax / gStep) + 1 }, (_, i) => i * gStep);
  // hollow dry-run rings first, so a filled marker at the same spot shows inside the ring
  const drawOrder = [...markers].sort((p, q) => (p.event === "SIMULATED" ? 0 : 1) - (q.event === "SIMULATED" ? 0 : 1));

  // the line, and a soft fill under each unbroken run of it
  let d = "";
  let area = "";
  let pen = false;
  let lastX = 0;
  const base = (M.top + PLOT_H).toFixed(1);
  for (const p of points) {
    if (p.gapBps === null) {
      if (pen) area += `L${lastX.toFixed(1)} ${base}Z`;
      pen = false;
      continue;
    }
    const px = x(p.t);
    const py = y(p.gapBps).toFixed(1);
    d += `${pen ? "L" : "M"}${px.toFixed(1)} ${py}`;
    area += pen ? `L${px.toFixed(1)} ${py}` : `M${px.toFixed(1)} ${base}L${px.toFixed(1)} ${py}`;
    lastX = px;
    pen = true;
  }
  if (pen) area += `L${lastX.toFixed(1)} ${base}Z`;
  const last = [...points].reverse().find((p) => p.gapBps !== null);
  const ticks = ticksFor(domain);

  const nearest = (px: number) => {
    let best = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(x(points[i].t) - px) < Math.abs(x(points[best].t) - px)) best = i;
    return best;
  };
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (points.length === 0) return;
    const i = active ?? points.length - 1;
    const step = e.shiftKey ? 20 : 1;
    if (e.key === "ArrowLeft") setActive(Math.max(0, i - step));
    else if (e.key === "ArrowRight") setActive(Math.min(points.length - 1, i + step));
    else if (e.key === "Home") setActive(0);
    else if (e.key === "End") setActive(points.length - 1);
    else if (e.key === "Escape") setActive(null);
    else return;
    e.preventDefault();
  };

  const a = active === null ? null : points[active];
  const TIP_W = 190;
  const tipLeft = a ? (x(a.t) + 12 + TIP_W > w ? x(a.t) - 12 - TIP_W : x(a.t) + 12) : 0;

  return (
    <div
      ref={boxRef}
      tabIndex={0}
      role="group"
      aria-label={`${label}. Latest ${last?.gapBps != null ? pct(last.gapBps) : "n/a"}, maximum ${pct(Math.max(0, ...known))}. Use left and right arrow keys to read the series.`}
      onKeyDown={onKey}
      onBlur={() => setActive(null)}
      onPointerLeave={() => setActive(null)}
      className="relative rounded-[4px] outline-offset-2"
    >
      {width > 0 ? (
        <svg width={w} height={M.top + PLOT_H + AXIS_H} className="block" aria-hidden="true">
          {grid.map((g) => (
            <g key={g}>
              <line x1={M.left} x2={w - M.right} y1={y(g)} y2={y(g)} stroke={GRID} strokeWidth={1} />
              <text x={M.left - 8} y={y(g) + 3.5} textAnchor="end" fontSize={10} fill="#A1A1AA" fontFamily="var(--font-mono)">
                {g % 100 === 0 ? g / 100 : (g / 100).toFixed(1)}%
              </text>
            </g>
          ))}
          {ticks.map((t) => (
            <text key={t} x={x(t)} y={M.top + PLOT_H + 16} textAnchor="middle" fontSize={10} fill="#A1A1AA" fontFamily="var(--font-mono)">
              {hhmmOrDate(t, domain)}
            </text>
          ))}
          <line x1={M.left} x2={w - M.right} y1={y(floorBps)} y2={y(floorBps)} stroke={FLOOR} strokeWidth={1} />
          <defs>
            <linearGradient id="gap-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="#00E5FF" stopOpacity="0.22" />
              <stop offset="1" stopColor="#00E5FF" stopOpacity="0" />
            </linearGradient>
          </defs>
          <path d={area} fill="url(#gap-fill)" className="fade-in" />
          <path d={d} pathLength={1} fill="none" stroke={LINE} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" className="draw-in" />
          {last && last.gapBps !== null ? (
            <g>
              {/* the live edge: the newest sample */}
              <circle cx={x(last.t)} cy={y(last.gapBps)} r={4} fill="#00E5FF" className="live-dot" />
              <circle cx={x(last.t)} cy={y(last.gapBps)} r={3} fill="#00E5FF" stroke={SURFACE} strokeWidth={1.5} />
            </g>
          ) : null}
          {last && last.gapBps !== null ? (
            <text x={x(last.t) + 8} y={y(last.gapBps) + 3.5} fontSize={10} fill="#E5E7EB" fontFamily="var(--font-mono)">
              {pct(last.gapBps)}
            </text>
          ) : null}
          {a ? (
            <g>
              <line x1={x(a.t)} x2={x(a.t)} y1={M.top} y2={M.top + PLOT_H} stroke="#6b6b73" strokeWidth={1} />
              {a.gapBps !== null ? <circle cx={x(a.t)} cy={y(a.gapBps)} r={4} fill={LINE} stroke={SURFACE} strokeWidth={2} /> : null}
            </g>
          ) : null}
          <rect
            x={M.left}
            y={M.top}
            width={plotW}
            height={PLOT_H}
            fill="transparent"
            onPointerMove={(e) => {
              if (points.length === 0) return;
              const r = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
              setActive(nearest(e.clientX - r.left));
            }}
          />
        </svg>
      ) : (
        <div style={{ height: M.top + PLOT_H + AXIS_H }} />
      )}

      {/* event markers link to their cycle: an 18px mark in a 44px hit area; overlapping dry-run rings sit underneath, Tab reaches each */}
      {width > 0
        ? drawOrder.map((m) => (
            <Link
              key={m.cycleId}
              href={`/cycles/${m.cycleId}`}
              aria-label={`${EVENT_STYLE[m.event].label} at ${hhmmss(m.t)} UTC, gap ${pct(m.gapBps)}. Open cycle.`}
              className="pop-in absolute grid size-11 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full focus-visible:outline-2 focus-visible:outline-signal"
              style={{ left: x(m.t), top: y(m.gapBps) }}
            >
              <svg width="18" height="18" aria-hidden="true">
                <EventMarker event={m.event} x={9} y={9} />
              </svg>
              {m.gapBps > yMax ? (
                <span className="pointer-events-none absolute left-1/2 top-full -translate-x-1/2 font-mono text-[10px] text-text">↑{pct(m.gapBps)}</span>
              ) : null}
            </Link>
          ))
        : null}

      {a ? (
        <div
          role="status"
          className="pointer-events-none absolute z-10 rounded-[4px] border border-border-strong bg-surface-raised px-3 py-2 text-xs shadow-lg"
          style={{ left: Math.max(0, tipLeft), top: M.top, width: TIP_W }}
        >
          <p className="font-mono text-sm font-medium text-text tabular">{a.gapBps === null ? "no price" : pct(a.gapBps)}</p>
          <p className="font-mono text-muted tabular">{new Date(a.t).toISOString().slice(0, 16).replace("T", " ")} UTC</p>
          {a.note ? <p className="mt-1 text-muted">{a.note}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
