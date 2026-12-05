import { ArrowUpRight } from "lucide-react";
import { LiveStatusPanel } from "@/components/landing/live-status";
import { Reveal } from "@/components/ui/reveal";
import { TechnicalLabel } from "@/components/ui/technical-label";
import { firstTrade } from "@/lib/landing-content";

const short = (h: string) => `${h.slice(0, 10)}…${h.slice(-8)}`;

// Real evidence, kept visually separate from the simulation above it.
export function FirstTrade() {
  return (
    <section id="evidence" aria-labelledby="evidence-title" className="mx-auto max-w-[80rem] px-6 pb-20 lg:px-16 lg:pb-36">
      <Reveal className="grid gap-8 border-t border-border pt-10 lg:grid-cols-12 lg:gap-8">
        <div className="lg:col-span-4">
          <TechnicalLabel className="text-success">Testnet Evidence · {firstTrade.date}</TechnicalLabel>
          <h3 id="evidence-title" className="mt-4 text-2xl font-semibold sm:text-[1.75rem]">
            {firstTrade.title}
          </h3>
          <p className="mt-4 text-base text-muted">{firstTrade.body}</p>
        </div>

        <dl className="grid grid-cols-1 gap-x-8 sm:grid-cols-2 lg:col-span-4">
          {firstTrade.facts.map((f) => (
            <div key={f.k} className="border-b border-border py-3">
              <dt className="font-mono text-xs text-muted">{f.k}</dt>
              <dd className="mt-1 text-base tabular text-text">{f.v}</dd>
            </div>
          ))}
        </dl>

        <div className="lg:col-span-4">
          <ul className="space-y-2">
            {firstTrade.txs.map((tx) => (
              <li key={tx.hash}>
                <a
                  href={tx.url}
                  className="group flex min-h-14 items-center justify-between gap-3 rounded-[4px] border border-border-strong px-4 py-2 transition-colors duration-150 hover:border-text"
                >
                  <span className="min-w-0">
                    <span className="block text-sm text-text">
                      {tx.leg} · {tx.chain}
                    </span>
                    <span className="block font-mono text-xs text-muted" title={tx.hash}>
                      {short(tx.hash)}
                    </span>
                  </span>
                  <ArrowUpRight aria-hidden="true" size={16} className="shrink-0 text-muted group-hover:text-text" />
                  <span className="sr-only"> (opens block explorer)</span>
                </a>
              </li>
            ))}
          </ul>
          <div className="mt-4 flex flex-wrap gap-x-6">
            <a
              href={firstTrade.logUrl}
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              {firstTrade.logCta}
              <ArrowUpRight aria-hidden="true" size={15} />
            </a>
            <a
              href={firstTrade.earlier.href}
              className="inline-flex min-h-11 items-center gap-1.5 text-sm text-muted underline-offset-4 hover:text-text hover:underline"
            >
              {firstTrade.earlier.label}
              <ArrowUpRight aria-hidden="true" size={15} />
            </a>
          </div>
        </div>
      </Reveal>
      <LiveStatusPanel />
    </section>
  );
}
