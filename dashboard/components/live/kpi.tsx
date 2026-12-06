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
    <div className={`raised bracketed min-w-0 rounded-md border bg-surface px-5 py-4 ${lead ? "border-border-strong/60 sm:col-span-full" : "border-border"}`}>
      <dt className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-muted">{label}</dt>
      <dd className={`mt-2 ${aside ? "flex flex-wrap items-baseline" : "min-w-0 whitespace-nowrap"} font-mono font-medium tracking-[-0.02em] ${lead ? "text-4xl" : "text-3xl"} ${TONE[tone]}`}>{children}</dd>
      {hint ? <p className={`${aside ? "mt-1" : "mt-2"} font-mono text-xs text-muted tabular`}>{hint}</p> : null}
      {/* the aside (a chart) gets its own full-width line under the number and its hint */}
      {aside ? <div className="mt-4">{aside}</div> : null}
    </div>
  );
}
