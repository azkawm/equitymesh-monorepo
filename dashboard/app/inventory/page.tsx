import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { SectionError } from "@/components/ui/section-error";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { api, settle } from "@/lib/api/client";
import { ago, ageSec, dateTimeUtc, priceE8, STOCK_DECIMALS, units, usdt } from "@/lib/format";
import { chainName } from "@/lib/server/chains";

export const metadata: Metadata = { title: "Inventory" };

// What the bot holds on each chain (it trades from pre-positioned inventory, no bridge in the
// loop) and whether the indexer that feeds the chain charts is keeping up.
export default async function InventoryPage() {
  const [inv, indexer] = await Promise.all([settle(api.inventory()), settle(api.indexer())]);

  return (
    <div className="space-y-8">
      <PageHeader title="Inventory">
        <p>
          The bot trades from balances it already holds on every chain, so no bridge sits in the trade loop. Values use the latest reference prices.
        </p>
      </PageHeader>

      {!inv.ok ? (
        <Panel title="Balances">
          <SectionError what="balances" error={inv.error} />
        </Panel>
      ) : inv.data === null ? (
        <Panel title="Balances">
          <p className="px-5 py-6 text-sm text-muted">No balances yet: the bot records them with its first cycle.</p>
        </Panel>
      ) : (
        <>
          <div className="flex flex-wrap items-end justify-between gap-4">
            <div>
              <p className="font-mono text-xs text-muted">Total value</p>
              <p className="mt-1 text-4xl font-semibold tracking-[-0.03em]">{usdt(inv.data.total)}</p>
            </div>
            <p className="font-mono text-xs text-muted">
              From{" "}
              <Link href={`/cycles/${inv.data.cycleId}`} className="text-primary underline-offset-4 hover:underline">
                cycle {inv.data.cycleId.slice(0, 8)}
              </Link>{" "}
              at {dateTimeUtc(inv.data.at)} · balances {inv.data.phase === "after" ? "after its trade" : "before trading"}
            </p>
          </div>

          <div className="grid gap-6 lg:grid-cols-2">
            {inv.data.chains.map((c) => (
              <Panel key={c.chainId} title={chainName(c.chainId)} meta={<span className="font-mono text-xs text-muted tabular">{usdt(c.total)}</span>}>
                <div className="overflow-x-auto">
                  {/* phones drop Price (value = balance x price) and tighten cells, so the table fits without scrolling */}
                  <table className="w-full text-left text-sm sm:min-w-[26rem]">
                    <caption className="sr-only">Balances on {chainName(c.chainId)}</caption>
                    <thead>
                      <tr className="border-b border-border font-mono text-xs text-muted">
                        <th scope="col" className="px-3 py-2.5 sm:px-4 font-normal">Asset</th>
                        <th scope="col" className="px-3 py-2.5 sm:px-4 text-right font-normal">Balance</th>
                        <th scope="col" className="hidden px-3 py-2.5 text-right font-normal sm:table-cell sm:px-4">Price</th>
                        <th scope="col" className="px-3 py-2.5 sm:px-4 text-right font-normal">Value</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr className="border-b border-border">
                        <th scope="row" className="px-3 py-2.5 sm:px-4 font-mono font-normal">mUSDT</th>
                        <td className="px-3 py-2.5 sm:px-4 text-right font-mono tabular">{units(c.quote, 6)}</td>
                        <td className="hidden px-3 py-2.5 text-right font-mono tabular text-muted sm:table-cell sm:px-4">1.00</td>
                        <td className="px-3 py-2.5 sm:px-4 text-right font-mono tabular">{units(c.quote, 6)}</td>
                      </tr>
                      {c.stocks.map((s) => (
                        <tr key={s.ticker} className="border-b border-border">
                          <th scope="row" className="px-3 py-2.5 sm:px-4 font-mono font-normal">{s.ticker}</th>
                          <td className="px-3 py-2.5 sm:px-4 text-right font-mono tabular">{units(s.balance, STOCK_DECIMALS, 4)}</td>
                          <td className="hidden px-3 py-2.5 text-right font-mono tabular text-muted sm:table-cell sm:px-4">{priceE8(s.priceE8)}</td>
                          <td className="px-3 py-2.5 sm:px-4 text-right font-mono tabular">{s.value === null ? "n/a" : units(s.value, 6)}</td>
                        </tr>
                      ))}
                      <tr>
                        <th scope="row" className="px-3 py-2.5 sm:px-4 font-mono font-normal">ETH (gas)</th>
                        <td className="px-3 py-2.5 sm:px-4 text-right font-mono tabular">{units(c.ethWei, 18, 5)}</td>
                        <td className="hidden px-3 py-2.5 text-right font-mono tabular text-muted sm:table-cell sm:px-4">n/a</td>
                        <td className="px-3 py-2.5 sm:px-4 text-right font-mono tabular">{c.ethValue === null ? "n/a" : units(c.ethValue, 6)}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </Panel>
            ))}
          </div>
        </>
      )}

      <Panel title="Indexer" meta={indexer.ok ? <span className="font-mono text-xs text-muted">stale after {indexer.data.staleAfterSec} s</span> : null}>
        {!indexer.ok ? (
          <SectionError what="indexer status" error={indexer.error} />
        ) : indexer.data.chains.length === 0 ? (
          <p className="px-5 py-6 text-sm text-muted">The indexer has not run yet. Chain prices, the gap chart and swaps need it.</p>
        ) : (
          <>
            {/* phones: one block per chain instead of a five-column scroller */}
            <ul aria-label="Indexer progress per chain" className="sm:hidden">
              {indexer.data.chains.map((c) => (
                <li key={c.chainId} className="border-b border-border px-4 py-3 last:border-b-0">
                  <p className="flex items-center justify-between gap-3">
                    <span>{c.name}</span>
                    {c.alive ? <StatusIndicator status="pass" label="Current" /> : <StatusIndicator status="warning" label="Stalled" />}
                  </p>
                  <p className="mt-1 flex flex-wrap gap-x-3 font-mono text-xs text-muted tabular">
                    <span>block {c.indexedBlock.toLocaleString("en-US")}</span>
                    <span>{c.lagBlocks.toLocaleString("en-US")} behind</span>
                    <span>updated {ago(ageSec(c.updatedAt))}</span>
                  </p>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto sm:block">
              <table className="w-full min-w-[34rem] text-left text-sm">
                <caption className="sr-only">Indexer progress per chain</caption>
                <thead>
                  <tr className="border-b border-border font-mono text-xs text-muted">
                    <th scope="col" className="px-4 py-2.5 font-normal">Chain</th>
                    <th scope="col" className="px-4 py-2.5 font-normal">State</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Indexed Block</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Behind</th>
                    <th scope="col" className="px-4 py-2.5 text-right font-normal">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {indexer.data.chains.map((c) => (
                    <tr key={c.chainId} className="border-b border-border last:border-b-0">
                      <th scope="row" className="px-4 py-2.5 font-normal">{c.name}</th>
                      <td className="px-4 py-2.5">{c.alive ? <StatusIndicator status="pass" label="Current" /> : <StatusIndicator status="warning" label="Stalled" />}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular">{c.indexedBlock.toLocaleString("en-US")}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular">{c.lagBlocks.toLocaleString("en-US")} blocks</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular text-muted">{ago(ageSec(c.updatedAt))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Panel>
    </div>
  );
}
