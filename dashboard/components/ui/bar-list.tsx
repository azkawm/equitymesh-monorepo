// Ranked counts as thin bars. The count and share are printed on every row, so the bars only carry
// proportion. `tone` colors a row by its label (outcomes: what happened matters more than how
// often nothing did); rows without one use the single series color.
export function BarList({ rows, total, empty, tone }: { rows: { label: string; count: number }[]; total: number; empty: string; tone?: Record<string, string> }) {
  if (rows.length === 0) return <p className="py-2 text-sm text-muted">{empty}</p>;
  const max = Math.max(1, ...rows.map((r) => r.count));
  return (
    <ul className="space-y-3">
      {rows.map((r, i) => (
        <li key={r.label}>
          <div className="flex items-baseline justify-between gap-3 font-mono text-xs">
            <span className="min-w-0 truncate text-text">{r.label}</span>
            <span className="shrink-0 text-muted tabular">
              {r.count.toLocaleString("en-US")}
              <span className="ml-2">{total > 0 ? `${((r.count / total) * 100).toFixed(r.count / total < 0.01 ? 2 : 1)}%` : ""}</span>
            </span>
          </div>
          <div aria-hidden="true" className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-raised">
            <div
              className={`bar-grow h-full rounded-full ${tone?.[r.label] ?? "bg-primary/70"}`}
              style={{ width: `${Math.max((r.count / max) * 100, r.count > 0 ? 1 : 0)}%`, animationDelay: `${i * 60}ms` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

export const toRows = (rec: Record<string, number>) =>
  Object.entries(rec)
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);
