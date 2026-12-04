import { ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { addressUrl, deployments, tickers } from "@/lib/deployments";
import { shortHex } from "@/lib/format";
import { POLICY_DEFAULTS } from "@/lib/policy";

export const metadata: Metadata = { title: "Issuer" };

// Issuer surface. What exists today is read-only and real (deployments, default
// policy); registration is a layout preview that cannot submit.
export default function IssuerPage() {
  const input = "min-h-11 w-full rounded-[4px] border border-border-strong bg-canvas px-3 text-sm text-text disabled:cursor-not-allowed disabled:text-muted";

  return (
    <div className="space-y-8">
      <PageHeader title="Issuer Portal">
        <p>
          The assets registered for arbitrage, where they are deployed, and the policy the bot applies to them. Registration by issuers is planned; the
          form below shows its shape but does not submit.
        </p>
      </PageHeader>

      <Panel title="Registered Assets" meta={<span className="font-mono text-xs text-muted">{tickers.length} stocks · {deployments.length} chains</span>}>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[46rem] text-left text-sm">
            <caption className="sr-only">Stock token address on each chain</caption>
            <thead>
              <tr className="border-b border-border font-mono text-xs text-muted">
                <th scope="col" className="px-4 py-2.5 font-normal">Stock</th>
                {deployments.map((d) => (
                  <th key={d.chainId} scope="col" className="px-4 py-2.5 font-normal">
                    {d.chainName}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {tickers.map((t) => (
                <tr key={t} className="border-b border-border last:border-b-0">
                  <th scope="row" className="px-4 py-3 font-normal">
                    <span className="font-mono font-medium">{t}</span>
                    <span className="ml-2 font-mono text-xs text-muted">{deployments[0].stocks.find((s) => s.ticker === t)?.stockSymbol}</span>
                  </th>
                  {deployments.map((d) => {
                    const s = d.stocks.find((x) => x.ticker === t);
                    const href = s ? addressUrl(d.chainId, s.stockToken) : null;
                    return (
                      <td key={d.chainId} className="px-4 py-3 font-mono text-xs">
                        {s && href ? (
                          <a href={href} title={s.stockToken} className="inline-flex min-h-9 items-center gap-1 text-primary underline-offset-4 hover:underline">
                            {shortHex(s.stockToken)}
                            <ArrowUpRight aria-hidden="true" size={12} />
                          </a>
                        ) : (
                          <span className="text-muted">not deployed</span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="border-t border-border px-4 py-3 font-mono text-xs text-muted">Source: contracts/deployments/*.json · quote token {deployments[0].quoteSymbol} on every chain</p>
      </Panel>

      <div className="grid gap-6 lg:grid-cols-[3fr_2fr]">
        <Panel title="Risk Policy" meta={<span className="font-mono text-xs text-muted">bot defaults · read-only</span>}>
          <dl className="divide-y divide-border px-5 text-sm">
            {POLICY_DEFAULTS.map((p) => (
              <div key={p.key} className="grid gap-1 py-2.5 sm:grid-cols-[1fr_auto] sm:gap-4">
                <dt>
                  <span className="text-text">{p.label}</span>
                  <span className="block font-mono text-xs text-muted">{p.key}</span>
                </dt>
                <dd className="font-mono tabular sm:text-right">
                  {p.value}
                  {p.note ? <span className="block text-xs text-muted">{p.note}</span> : null}
                </dd>
              </div>
            ))}
          </dl>
          <p className="border-t border-border px-5 py-3 text-xs text-muted">Set through the bot&apos;s environment (bot/src/config/env.ts). The UI never changes policy.</p>
        </Panel>

        <Panel
          title="Register an Asset"
          meta={<span className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-warning">Coming soon</span>}
        >
          {/* TODO(integration): issuer registration. Until it exists the form is disabled and cannot submit. */}
          <form aria-describedby="register-note" className="space-y-4 p-5">
            <fieldset disabled className="space-y-4">
              <label className="block space-y-1.5 text-sm">
                <span className="text-muted">Ticker</span>
                <input name="ticker" placeholder="e.g. TSLA" className={input} />
              </label>
              <label className="block space-y-1.5 text-sm">
                <span className="text-muted">Token Symbol</span>
                <input name="symbol" placeholder="e.g. mTSLA" className={input} />
              </label>
              <fieldset className="space-y-2 text-sm">
                <legend className="text-muted">Chains</legend>
                {deployments.map((d) => (
                  <label key={d.chainId} className="flex min-h-9 items-center gap-2.5">
                    <input type="checkbox" name="chains" value={d.chainId} className="size-4 accent-[var(--color-primary)]" />
                    {d.chainName}
                  </label>
                ))}
              </fieldset>
              <button type="submit" className="min-h-11 w-full rounded-[4px] bg-surface-raised text-sm text-muted">
                Submit for Review
              </button>
            </fieldset>
            <p id="register-note" className="text-xs text-muted">
              Not available yet. Assets are added by deploying contracts and updating contracts/deployments.
            </p>
          </form>
        </Panel>
      </div>
    </div>
  );
}
