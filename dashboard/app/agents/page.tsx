import { ArrowUpRight } from "lucide-react";
import type { Metadata } from "next";
import { PageHeader, Panel } from "@/components/ui/page-header";
import { SectionError } from "@/components/ui/section-error";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { api, settle } from "@/lib/api/client";
import { chainColor } from "@/lib/chain-colors";
import { ago, ageSec } from "@/lib/format";
import { chainName, CHAINS } from "@/lib/server/chains";

export const metadata: Metadata = { title: "Agents" };

// Who the agents are, as ENS says it. Everything on this page is resolved from ENS at request time
// (ENSv2 on Sepolia): the list of agents is a record of the fleet's name, each card is a sub-name.
// The bot's "status" is written by the bot's own wallet, which may edit that one record and no other.

const short = (a: string) => `${a.slice(0, 8)}…${a.slice(-6)}`;
const walletUrl = (address: string) => `${CHAINS[11155111]?.explorer ?? "https://sepolia.etherscan.io"}/address/${address}`;

function Ext({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 break-all text-primary underline-offset-4 hover:underline">
      {children}
      <ArrowUpRight aria-hidden="true" size={13} className="shrink-0" />
    </a>
  );
}

export default async function AgentsPage() {
  const fleet = await settle(api.agents());

  if (!fleet.ok) {
    return (
      <div className="space-y-8">
        <PageHeader title="Agents" />
        <Panel title="ENS">
          <SectionError what="the agent fleet from ENS" error={fleet.error} />
        </Panel>
      </div>
    );
  }
  const f = fleet.data;

  return (
    <div className="space-y-8">
      <PageHeader title="Agents">
        <p>
          Every agent has a name others can find, verify and pay. This page is read from{" "}
          <Ext href={f.explorerUrl}>
            <span className="font-mono">{f.name}</span>
          </Ext>{" "}
          in ENS (Sepolia), not from our own configuration.
        </p>
      </PageHeader>

      <section aria-label="Fleet" className="raised bracketed rounded-md border border-border-strong/60 bg-surface px-5 py-4">
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <h2 className="font-mono text-2xl font-medium tracking-[-0.02em]">{f.name}</h2>
          <p className="font-mono text-xs text-muted">
            resolved {ago(ageSec(f.readAt))} · {f.agents.length} agent{f.agents.length === 1 ? "" : "s"} listed in its <span className="text-text">equitymesh.agents</span> record
          </p>
        </div>
        {f.description ? <p className="mt-2 max-w-[60rem] text-sm text-muted">{f.description}</p> : null}
        {f.address ? (
          <p className="mt-2 font-mono text-xs text-muted">
            owner wallet <Ext href={walletUrl(f.address)}>{short(f.address)}</Ext>
          </p>
        ) : null}
      </section>

      {f.agents.length === 0 ? (
        <p className="rounded-md border border-border bg-surface px-5 py-6 text-sm text-muted">The fleet name lists no agents.</p>
      ) : (
        <ul className="grid gap-5 lg:grid-cols-2">
          {f.agents.map((a) => (
            <li key={a.name} className="raised row-in min-w-0 rounded-md border border-border bg-surface">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border px-5 py-4">
                <div className="min-w-0">
                  <h3 className="break-all font-mono text-lg font-medium tracking-[-0.01em]">{a.name}</h3>
                  {a.role ? <p className="mt-0.5 font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-signal">{a.role}</p> : null}
                </div>
                <Ext href={a.explorerUrl}>
                  <span className="font-mono text-xs">ENS records</span>
                </Ext>
              </div>

              <div className="space-y-4 px-5 py-4">
                {a.description ? <p className="text-sm text-text">{a.description}</p> : null}

                <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-[7.5rem_1fr]">
                  <dt className="font-mono text-xs text-muted">Wallet</dt>
                  <dd className="min-w-0 font-mono text-xs">
                    {a.address ? (
                      <>
                        <Ext href={walletUrl(a.address)}>{a.address}</Ext>
                        {a.hederaAccount ? <span className="mt-1 block text-muted">Hedera account {a.hederaAccount}</span> : null}
                      </>
                    ) : (
                      <span className="text-muted">none: this agent does not hold funds</span>
                    )}
                  </dd>

                  {a.chains.length > 0 ? (
                    <>
                      <dt className="font-mono text-xs text-muted">Chains</dt>
                      <dd className="flex flex-wrap gap-x-4 gap-y-1 font-mono text-xs">
                        {a.chains.map((id) => (
                          <span key={id} className="inline-flex items-center gap-1.5">
                            <span aria-hidden="true" className="size-2 rounded-full" style={{ background: chainColor(id) }} />
                            {chainName(id)}
                          </span>
                        ))}
                      </dd>
                    </>
                  ) : null}

                  {a.endpoints.web || a.endpoints.mcp || a.endpoints.a2a ? (
                    <>
                      <dt className="font-mono text-xs text-muted">Reach it</dt>
                      <dd className="min-w-0 space-y-1 font-mono text-xs">
                        {(["web", "mcp", "a2a"] as const).map((p) =>
                          a.endpoints[p] ? (
                            <p key={p}>
                              <span className="mr-2 text-muted">{p}</span>
                              <Ext href={a.endpoints[p]!}>{a.endpoints[p]}</Ext>
                            </p>
                          ) : null,
                        )}
                      </dd>
                    </>
                  ) : null}
                </dl>

                {a.status ? (
                  <div className="rounded-[4px] border border-success/40 bg-success/[0.06] px-4 py-3">
                    <p className="flex flex-wrap items-center justify-between gap-2">
                      <StatusIndicator status="live" label="Published by the agent itself" />
                      <span className="font-mono text-xs text-muted">{ago(ageSec(a.status.at))}</span>
                    </p>
                    <dl className="mt-2 grid gap-x-6 gap-y-1 font-mono text-xs sm:grid-cols-2">
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted">Mode</dt>
                        <dd>{a.status.mode}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted">Trading on</dt>
                        <dd>{a.status.chains.length} chains</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted">Realized net, 24 h</dt>
                        <dd>{a.status.realizedNet24h === null ? "n/a" : `${a.status.realizedNet24h} mUSDT`}</dd>
                      </div>
                      <div className="flex justify-between gap-3">
                        <dt className="text-muted">Trades, 24 h</dt>
                        <dd>{a.status.trades24h ?? "n/a"}</dd>
                      </div>
                      {a.status.lastTrade ? (
                        <div className="flex justify-between gap-3 sm:col-span-2">
                          <dt className="text-muted">Last trade</dt>
                          <dd className="text-right">
                            {a.status.lastTrade.ticker}: {chainName(a.status.lastTrade.buyChainId)} → {chainName(a.status.lastTrade.sellChainId)}
                            {a.status.lastTrade.net === null ? "" : `, ${a.status.lastTrade.net} mUSDT`}
                          </dd>
                        </div>
                      ) : null}
                    </dl>
                    <p className="mt-2 text-xs text-muted">
                      The <span className="font-mono text-text">equitymesh.status</span> record of this name. The agent&apos;s wallet may edit this one record and nothing else (ENSv2 Enhanced Access
                      Control).
                    </p>
                  </div>
                ) : null}

                {a.context ? (
                  <details className="group rounded-[4px] border border-border">
                    <summary className="cursor-pointer px-4 py-2.5 font-mono text-xs text-primary">What it tells other agents (agent-context)</summary>
                    <pre className="overflow-x-auto whitespace-pre-wrap border-t border-border px-4 py-3 font-mono text-xs text-muted">{a.context}</pre>
                  </details>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
