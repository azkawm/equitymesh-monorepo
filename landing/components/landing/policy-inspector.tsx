import { ArrowUpRight } from "lucide-react";
import { Reveal } from "@/components/ui/reveal";
import { SectionHeading } from "@/components/ui/section-heading";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { TechnicalLabel } from "@/components/ui/technical-label";
import { usd } from "@/lib/demo/amm";
import { buildScenarios, DEMO_POLICY, type PolicyCheck } from "@/lib/demo/scenarios";
import { control, links } from "@/lib/landing-content";

// null: a yes/no condition with no numeric limit.
const RULE: Record<PolicyCheck["id"], { guards: string; limit: string | null }> = {
  eligibility: { guards: "Asset is registered and supported on both venues", limit: null },
  freshness: { guards: "Reference price is recent enough to trust", limit: `≤ ${DEMO_POLICY.maxReferenceAgeSec}s` },
  inventory: { guards: "Both legs funded from inventory already on each chain", limit: "≥ leg size" },
  profit: { guards: "Estimated net after fees and costs clears the floor", limit: `≥ ${usd(DEMO_POLICY.minNetProfit)}` },
  slippage: { guards: "Each leg carries an on-chain minimum output", limit: `${DEMO_POLICY.maxSlippageBps} bps` },
  exposure: { guards: "Notional per trade stays under the cap", limit: `≤ ${usd(DEMO_POLICY.maxNotional, 0)}` },
};

export function PolicyInspector() {
  const { profitable, stale } = buildScenarios();
  const columns = [
    { label: "Profitable", checks: profitable.policy },
    { label: "Stale Reference", checks: stale.policy },
  ];

  return (
    <section id="control" aria-labelledby="control-title" className="border-y border-border bg-surface">
      <div className="mx-auto max-w-[80rem] px-6 py-20 lg:px-16 lg:py-36">
        <SectionHeading id="control" eyebrow={control.eyebrow} title={control.title} className="max-w-[46rem]">
          <p>{control.body}</p>
        </SectionHeading>

        <Reveal className="mt-14">
          <div className="bracketed overflow-hidden rounded-md border border-border bg-canvas">
            <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 sm:px-6">
              <p className="font-mono text-[0.8125rem] text-muted">Policy Inspector · Demo Policy</p>
              <p className="font-mono text-xs text-muted">First Failing Check Decides</p>
            </div>

            <table className="w-full border-collapse text-left">
              <caption className="sr-only">
                Six policy checks, what each guards, its limit, and the result in the profitable and stale reference scenarios.
              </caption>
              {/* phones: the column labels show once here instead of inside every check */}
              <thead className="block md:table-header-group">
                <tr className="grid grid-cols-[0.8fr_1fr_1fr] gap-x-4 border-b border-border px-4 py-3 font-mono text-xs text-muted md:table-row md:p-0">
                  <th scope="col" className="hidden px-6 py-3 font-normal md:table-cell">Check</th>
                  <th scope="col" className="font-normal md:px-4 md:py-3">Limit</th>
                  {columns.map((c) => (
                    <th key={c.label} scope="col" className="font-normal md:px-4 md:py-3">
                      {c.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {profitable.policy.map((check, i) => (
                  // phones: the check across the full width, then limit and both results under the header's columns
                  <tr key={check.id} className="grid grid-cols-[0.8fr_1fr_1fr] gap-x-4 gap-y-3 border-b border-border px-4 py-4 last:border-b-0 md:table-row md:p-0">
                    <th scope="row" className="col-span-3 font-normal md:px-6 md:py-5">
                      <span className="block text-base font-medium text-text">{check.name}</span>
                      <span className="mt-1 block text-sm text-muted">{RULE[check.id].guards}</span>
                      <span className="mt-1 block font-mono text-xs text-muted">{check.code}</span>
                    </th>
                    <td className="font-mono text-sm text-text tabular md:px-4 md:py-5">
                      {RULE[check.id].limit ?? <span className="text-muted">n/a</span>}
                    </td>
                    {columns.map((c) => (
                      <td key={c.label} className="md:px-4 md:py-5">
                        <StatusIndicator status={c.checks[i].status} />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Reveal>

        <div className="mt-16 grid gap-10 lg:grid-cols-12 lg:gap-8">
          <div className="lg:col-span-5">
            <TechnicalLabel className="text-warning">Non-Atomic Execution</TechnicalLabel>
            <h3 className="mt-4 text-2xl font-semibold sm:text-[1.75rem]">{control.nonAtomicTitle}</h3>
          </div>
          <div className="lg:col-span-6 lg:col-start-7">
            <ol className="space-y-4">
              {control.nonAtomic.map((line, i) => (
                <li key={i} className="grid grid-cols-[2rem_1fr] text-base text-muted">
                  <span className="font-mono text-sm text-text tabular">{String(i + 1).padStart(2, "0")}</span>
                  {line}
                </li>
              ))}
            </ol>
            <p className="mt-8 border-l border-border-strong pl-4 text-sm text-muted">{control.limits}</p>
            <a
              href={links.failedLegPolicy}
              className="mt-6 inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              {control.policyCta}
              <ArrowUpRight aria-hidden="true" size={15} />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
