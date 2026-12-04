import Link from "next/link";
import { OutcomeBadge } from "@/components/ui/outcome-badge";
import { chainName } from "@/lib/deployments";
import { quote, timeUtc } from "@/lib/format";
import type { CycleRecord } from "@/lib/types/cycle-record";

// The deciding fields first: when, which stock, what happened and why. Net is last
// because most cycles never get that far.
export function CycleTable({ cycles, caption }: { cycles: CycleRecord[]; caption: string }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[46rem] border-collapse text-left text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr className="border-b border-border font-mono text-xs text-muted">
            <th scope="col" className="px-4 py-2.5 font-normal">Time</th>
            <th scope="col" className="px-4 py-2.5 font-normal">Stock</th>
            <th scope="col" className="px-4 py-2.5 font-normal">Outcome</th>
            <th scope="col" className="px-4 py-2.5 font-normal">Reason</th>
            <th scope="col" className="px-4 py-2.5 font-normal">Route</th>
            <th scope="col" className="px-4 py-2.5 text-right font-normal">Net</th>
          </tr>
        </thead>
        <tbody>
          {cycles.map((c) => {
            const net = c.costs.actual?.net ?? c.costs.estimated?.net ?? null;
            const route =
              c.proposal?.buyChainId && c.proposal.sellChainId
                ? `${chainName(c.proposal.buyChainId)} → ${chainName(c.proposal.sellChainId)}`
                : "n/a";
            return (
              <tr key={c.cycleId} className="group border-b border-border last:border-b-0 hover:bg-surface-raised">
                <td className="whitespace-nowrap px-4 py-3 font-mono text-xs tabular">
                  <Link href={`/cycles/${c.cycleId}`} className="-my-3 inline-flex min-h-11 items-center text-text underline-offset-4 group-hover:underline">
                    {timeUtc(c.startedAt)}
                  </Link>
                  {c.mode === "DRY_RUN" ? <span className="ml-2 text-muted">dry run</span> : null}
                </td>
                <td className="px-4 py-3 font-mono">{c.ticker ?? <span className="text-muted">n/a</span>}</td>
                <td className="px-4 py-3">
                  <OutcomeBadge outcome={c.outcome} />
                </td>
                <td className="px-4 py-3 font-mono text-xs text-muted">{c.reasonCode}</td>
                <td className="px-4 py-3 text-muted">{route}</td>
                {/* only a settled trade's net is a result; an estimate on a rejected or failed cycle is muted */}
                <td className={`whitespace-nowrap px-4 py-3 text-right font-mono tabular ${c.costs.actual ? "text-text" : "text-muted"}`}>
                  {net === null ? (
                    <span className="text-muted">n/a</span>
                  ) : (
                    <>
                      {quote(net, c.assets.quoteDecimals, c.assets.quoteSymbol, { signed: true })}
                      <span className="block text-xs text-muted">{c.costs.actual ? "realized" : "estimated"}</span>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
