import Link from "next/link";
import { OutcomeBadge } from "@/components/ui/outcome-badge";
import type { CycleSummary } from "@/lib/api/types";
import { bps, timeUtc, usdt } from "@/lib/format";
import { chainName } from "@/lib/server/chains";

// The deciding fields first: when, which stock, what happened and why. Net is last
// because most cycles never get that far.
export function CycleTable({ cycles, caption }: { cycles: CycleSummary[]; caption: string }) {
  return (
    <>
      {/* phones: one tappable two-line row per cycle, so the outcome is never off-screen */}
      <ul aria-label={caption} className="sm:hidden">
        {cycles.map((c) => {
          const net = c.actualNet ?? c.estimatedNet;
          return (
            <li key={c.cycleId} className="row-in border-b border-border last:border-b-0">
              <Link href={`/cycles/${c.cycleId}`} className="block px-4 py-3 hover:bg-surface-raised">
                <span className="flex items-center justify-between gap-3 whitespace-nowrap">
                  <span className="font-mono text-xs text-text tabular">
                    {c.startedAt.slice(5, 10)} {timeUtc(c.startedAt)}
                  </span>
                  <OutcomeBadge outcome={c.outcome} />
                </span>
                <span className="mt-1 flex flex-wrap gap-x-3 font-mono text-xs text-muted tabular">
                  <span className="text-text">{c.ticker ?? "all stocks"}</span>
                  {c.mode === "DRY_RUN" ? <span>dry run</span> : null}
                  {c.reasonCode ? <span>{c.reasonCode}</span> : null}
                  <span>gap {bps(c.gapBps)}</span>
                  {net !== null ? <span className={c.actualNet ? "text-text" : ""}>{usdt(net, true)}</span> : null}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="hidden overflow-x-auto sm:block">
        <table className="w-full min-w-[50rem] border-collapse text-left text-sm">
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr className="border-b border-border font-mono text-xs text-muted">
              <th scope="col" className="px-4 py-2.5 font-normal">Time</th>
              <th scope="col" className="px-4 py-2.5 font-normal">Stock</th>
              <th scope="col" className="px-4 py-2.5 font-normal">Outcome</th>
              <th scope="col" className="px-4 py-2.5 font-normal">Reason</th>
              <th scope="col" className="px-4 py-2.5 text-right font-normal">Gap</th>
              <th scope="col" className="px-4 py-2.5 font-normal">Route</th>
              <th scope="col" className="px-4 py-2.5 text-right font-normal">Net</th>
            </tr>
          </thead>
          <tbody>
            {cycles.map((c) => {
              const net = c.actualNet ?? c.estimatedNet;
              const route = c.buyChainId && c.sellChainId ? `${chainName(c.buyChainId)} → ${chainName(c.sellChainId)}` : null;
              return (
                <tr key={c.cycleId} className="row-in group border-b border-border last:border-b-0 hover:bg-surface-raised">
                  <td className="whitespace-nowrap px-4 py-3 font-mono text-xs tabular">
                    <Link href={`/cycles/${c.cycleId}`} className="-my-3 inline-flex min-h-11 items-center text-text underline-offset-4 group-hover:underline">
                      {c.startedAt.slice(5, 10)} {timeUtc(c.startedAt)}
                    </Link>
                    {c.mode === "DRY_RUN" ? <span className="ml-2 text-muted">dry run</span> : null}
                  </td>
                  {/* no ticker: the cycle evaluated every stock and none got as far as a proposal */}
                  <td className="px-4 py-3 font-mono">{c.ticker ?? <span className="text-xs text-muted">all stocks</span>}</td>
                  <td className="px-4 py-3">
                    <OutcomeBadge outcome={c.outcome} />
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-muted">{c.reasonCode ?? "n/a"}</td>
                  <td className="px-4 py-3 text-right font-mono tabular text-muted">{bps(c.gapBps)}</td>
                  <td className="px-4 py-3 text-muted">{route ?? "n/a"}</td>
                  {/* only a settled trade's net is a result; an estimate is muted */}
                  <td className={`whitespace-nowrap px-4 py-3 text-right font-mono tabular ${c.actualNet ? "text-text" : "text-muted"}`}>
                    {net === null ? (
                      "n/a"
                    ) : (
                      <>
                        {usdt(net, true)}
                        <span className="block text-xs text-muted">{c.actualNet ? "realized" : "estimated"}</span>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
