import { Reveal } from "@/components/ui/reveal";
import { SectionHeading } from "@/components/ui/section-heading";
import { spread, usd, pct } from "@/lib/demo/amm";
import { BUY_VENUE, DEMO_INPUTS, SELL_VENUE } from "@/lib/demo/scenarios";
import { problem } from "@/lib/landing-content";

const A = DEMO_INPUTS.buyPool.quote / DEMO_INPUTS.buyPool.stock;
const B = DEMO_INPUTS.sellPool.quote / DEMO_INPUTS.sellPool.stock;

function PoolPanel({ chain, name, price }: { chain: string; name: string; price: number }) {
  return (
    <div className="rounded-md border border-border bg-surface p-5 sm:p-6">
      <p className="font-mono text-xs text-muted">{chain}</p>
      <p className="mt-6 text-sm text-muted">{name} · Illustrative Spot</p>
      <p className="mt-1 font-mono text-3xl font-medium tabular text-text sm:text-4xl">{usd(price)}</p>
    </div>
  );
}

export function Fragmentation() {
  return (
    <section id="problem" aria-labelledby="problem-title" className="mx-auto max-w-[80rem] px-6 py-20 lg:px-16 lg:py-36">
      <div className="grid gap-12 lg:grid-cols-12 lg:gap-8">
        <SectionHeading id="problem" eyebrow={problem.eyebrow} title={problem.title} className="lg:col-span-5">
          <p>{problem.body}</p>
        </SectionHeading>

        <Reveal className="lg:col-span-6 lg:col-start-7 lg:pt-4">
          <figure className="m-0">
            <div className="grid items-stretch sm:grid-cols-[1fr_auto_1fr] sm:items-center">
              <PoolPanel chain={BUY_VENUE} name="Pool A" price={A} />
              {/* interrupted connector: the two venues do not see each other */}
              <div aria-hidden="true" className="flex h-12 flex-col items-center sm:h-auto sm:w-16 sm:flex-row">
                <span className="w-px flex-1 bg-border-strong sm:h-px sm:w-auto" />
                <span className="my-1 font-mono text-xs text-danger sm:mx-1 sm:my-0">×</span>
                <span className="w-px flex-1 bg-border-strong sm:h-px sm:w-auto" />
              </div>
              <PoolPanel chain={SELL_VENUE} name="Pool B" price={B} />
            </div>

            <dl className="mt-6 grid grid-cols-2 border-t border-border pt-4 font-mono text-sm">
              <div>
                <dt className="text-muted">Reference</dt>
                <dd className="mt-1 tabular text-text">{usd(DEMO_INPUTS.reference)}</dd>
              </div>
              <div>
                <dt className="text-muted">Spread (Midpoint)</dt>
                <dd className="mt-1 tabular text-warning">{pct(spread(A, B))}</dd>
              </div>
            </dl>
            <figcaption className="mt-6 max-w-[36rem] text-sm text-muted">{problem.caption}</figcaption>
          </figure>
        </Reveal>
      </div>
    </section>
  );
}
