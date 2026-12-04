import { ArrowUpRight } from "lucide-react";
import { AppCta } from "@/components/ui/app-cta";
import { Reveal } from "@/components/ui/reveal";
import { SectionHeading } from "@/components/ui/section-heading";
import { TechnicalLabel } from "@/components/ui/technical-label";
import { links, participation } from "@/lib/landing-content";

// Source: contracts/deployments/<chainId>.json
const DEPLOYMENTS = [
  { chain: "Base Sepolia", id: "84532" },
  { chain: "Unichain Sepolia", id: "1301" },
  { chain: "Ethereum Sepolia", id: "11155111" },
];

function MarketMap() {
  return (
    <figure className="m-0 rounded-md border border-border bg-canvas p-4 sm:p-5">
      <figcaption className="mb-4 flex items-center justify-between font-mono text-xs text-muted">
        <span>Registry · 4 Stocks / mUSDT</span>
        <span>Testnet</span>
      </figcaption>
      <ul className="grid gap-3 sm:grid-cols-3">
        {DEPLOYMENTS.map((d) => (
          <li key={d.id} className="rounded-[4px] border border-border bg-surface p-3">
            <p className="text-sm text-text">{d.chain}</p>
            <p className="mt-1 font-mono text-xs text-muted tabular">chain {d.id}</p>
            <div aria-hidden="true" className="mt-4 flex items-center gap-2">
              <span className="size-2.5 rounded-[2px] bg-primary" />
              <span className="h-px flex-1 bg-border-strong" />
              <span className="size-2.5 rounded-[2px] border border-primary" />
            </div>
            <p className="mt-2 font-mono text-xs text-muted">4 v4 pools + hook</p>
          </li>
        ))}
      </ul>
    </figure>
  );
}

function AgentGraph() {
  const nodes = ["Operator Wallet", "Agent Runtime", "Risk Engine", "Router · Leg 1", "Router · Leg 2"];
  return (
    <figure className="m-0 rounded-md border border-border bg-surface p-4 font-mono text-[0.8125rem] sm:p-5">
      <figcaption className="mb-4 text-xs text-muted">Agent Graph</figcaption>
      <ol className="relative space-y-3 pl-6">
        <span aria-hidden="true" className="absolute bottom-3 left-[5px] top-3 w-px bg-border-strong" />
        {nodes.map((n, i) => (
          <li key={n} className="relative flex items-center gap-3">
            <span
              aria-hidden="true"
              className={`absolute -left-6 size-[11px] rounded-full border ${i === 1 ? "border-signal bg-signal" : "border-border-strong bg-canvas"}`}
            />
            <span className={i === 1 ? "text-signal" : "text-text"}>{n}</span>
          </li>
        ))}
      </ol>
    </figure>
  );
}

export function Participation() {
  const { issuer, operator } = participation;
  return (
    <section aria-labelledby="participate-title" className="mx-auto max-w-[80rem] px-6 py-20 lg:px-16 lg:py-36">
      <SectionHeading id="participate" eyebrow={participation.eyebrow} title={participation.title} className="max-w-[52rem]" />

      <div className="mt-14 grid gap-6 lg:grid-cols-12">
        <Reveal className="flex flex-col rounded-md border border-border bg-surface-raised p-6 sm:p-8 lg:col-span-7">
          <TechnicalLabel className="text-primary">Issuer</TechnicalLabel>
          <h3 className="mt-3 text-2xl font-semibold">{issuer.label}</h3>
          <ul className="mt-6 space-y-2 text-base text-muted">
            {issuer.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <div className="mt-8">
            <MarketMap />
          </div>
          <div className="mt-auto pt-8">
            <AppCta label={issuer.cta} href={null} />
          </div>
        </Reveal>

        <Reveal className="flex flex-col rounded-md border border-border bg-canvas p-6 sm:p-8 lg:col-span-5">
          <TechnicalLabel className="text-signal">Operator</TechnicalLabel>
          <h3 className="mt-3 text-2xl font-semibold">{operator.label}</h3>
          <ul className="mt-6 space-y-2 text-base text-muted">
            {operator.items.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
          <div className="mt-8">
            <AgentGraph />
          </div>
          <p className="mt-6 text-sm text-muted">{operator.note}</p>
          <div className="mt-8 flex flex-wrap items-center gap-x-5 gap-y-3">
            <AppCta label={operator.cta} href={null} />
            <a
              href={links.botReadme}
              className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline"
            >
              {operator.botCta}
              <ArrowUpRight aria-hidden="true" size={15} />
            </a>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
