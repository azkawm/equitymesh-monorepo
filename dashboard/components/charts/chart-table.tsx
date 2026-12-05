import type { ReactNode } from "react";

// The table view behind a chart: every value the chart draws, for screen readers and exact reads.
// A native <details>, so it opens by keyboard with no script; rows newest first.
export function ChartTable({
  summary,
  caption,
  columns,
  rows,
}: {
  summary: string;
  caption: string;
  columns: { label: string; numeric?: boolean }[];
  rows: { key: string; cells: ReactNode[] }[];
}) {
  return (
    <details className="group mt-4 rounded-[4px] border border-border">
      <summary className="flex min-h-11 cursor-pointer items-center px-4 font-mono text-xs text-primary underline-offset-4 hover:underline">
        {summary}
      </summary>
      <div className="max-h-96 overflow-auto border-t border-border">
        <table className="w-full text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead className="sticky top-0 bg-surface">
            <tr className="border-b border-border font-mono text-xs text-muted">
              {columns.map((c) => (
                <th key={c.label} scope="col" className={`px-3 py-2 font-normal sm:px-4 ${c.numeric ? "text-right" : ""}`}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-border last:border-b-0">
                {r.cells.map((cell, i) => (
                  <td key={i} className={`px-3 py-2 font-mono text-xs tabular sm:px-4 ${columns[i]?.numeric ? "text-right" : ""}`}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
