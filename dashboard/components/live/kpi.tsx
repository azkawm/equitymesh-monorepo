import type { ReactNode } from "react";

const TONE = { default: "text-text", success: "text-success", danger: "text-danger" };

/** A headline number: the page's focal point. `lead` is the one that matters most. */
export function Kpi({
  label,
  hint,
  children,
  tone = "default",
  lead = false,
  aside,
}: {
  label: string;
  hint?: string;
  children: ReactNode;
  tone?: keyof typeof TONE;
  lead?: boolean;
  aside?: ReactNode;
}) {
  return (
    <div className={`raised bracketed min-w-0 rounded-md border bg-surface px-5 py-4 ${lead ? "border-border-strong/60" : "border-border"}`}>
      <dt className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted">{label}</dt>
      {/* wraps so the aside drops below the number instead of covering it */}
      <div className="mt-2 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
        <dd className={`${aside ? "flex max-w-full flex-wrap items-baseline" : "min-w-0 whitespace-nowrap"} font-mono font-medium tracking-[-0.02em] ${lead ? "text-4xl" : "text-3xl"} ${TONE[tone]}`}>{children}</dd>
        {aside}
      </div>
      {hint ? <p className="mt-2 font-mono text-xs text-muted tabular">{hint}</p> : null}
    </div>
  );
}

/** Realized net of the latest live trades, oldest to newest: up = profit (green), down = loss (red). */
export function NetBars({ values }: { values: number[] }) {
  if (values.length < 2) return null;
  const W = 6;
  const GAP = 3;
  const H = 40;
  const max = Math.max(...values.map(Math.abs), 0.000001);
  const width = values.length * (W + GAP) - GAP;
  return (
    <div className="flex shrink-0 flex-col gap-1.5">
      <svg width={width} height={H} role="img" aria-label={`Realized net of the last ${values.length} live trades`} className="shrink-0 overflow-visible">
        <line x1={0} x2={width} y1={H / 2} y2={H / 2} stroke="var(--color-border)" strokeWidth={1} />
        {values.map((v, i) => {
          const h = Math.max(2, (Math.abs(v) / max) * (H / 2 - 1));
          return (
            <rect
              key={i}
              className="pop-in"
              style={{ animationDelay: `${i * 25}ms`, transformBox: "fill-box", transformOrigin: v >= 0 ? "bottom" : "top" }}
              x={i * (W + GAP)}
              y={v >= 0 ? H / 2 - h : H / 2}
              width={W}
              height={h}
              rx={1.5}
              fill={v >= 0 ? "var(--color-success)" : "var(--color-danger)"}
            />
          );
        })}
      </svg>
      <p className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted tabular">last {values.length} trades</p>
    </div>
  );
}
