import { ArrowDown, ArrowUpRight } from "lucide-react";
import { DotGlow } from "@/components/ui/dot-glow";
import { TechnicalLabel } from "@/components/ui/technical-label";
import { hero, links } from "@/lib/landing-content";
import { MarketMesh } from "./market-mesh";

export function Hero() {
  return (
    <section id="top" aria-labelledby="hero-title" className="dot-plane relative -mt-16 pt-16">
      <DotGlow />
      <div className="relative mx-auto grid max-w-[80rem] items-center gap-12 px-6 pb-16 pt-12 lg:min-h-[45rem] lg:grid-cols-12 lg:gap-8 lg:px-16 lg:pb-20 lg:pt-10">
        <div className="lg:col-span-6">
          <TechnicalLabel eyebrow className="mb-6 text-signal">
            {hero.eyebrow}
          </TechnicalLabel>
          <h1 id="hero-title" className="text-[length:var(--text-h1)] font-semibold">
            <span className="line-mask">
              <span>{hero.titleA}</span>
            </span>{" "}
            <span className="line-mask text-signal">
              <span>{hero.titleB}</span>
            </span>
          </h1>
          <p className="mt-8 max-w-[34rem] text-base leading-[1.65] text-muted sm:text-lg">{hero.body}</p>
          <div className="hero-in mt-10 flex flex-wrap items-center gap-3">
            <a
              href="#demo"
              className="press inline-flex min-h-12 items-center gap-2 rounded-[4px] bg-primary px-5 text-[0.9375rem] font-medium text-canvas hover:bg-[#66efff]"
            >
              {hero.primaryCta}
              <ArrowDown aria-hidden="true" size={16} />
            </a>
            <a
              href={links.architecture}
              className="press inline-flex min-h-12 items-center gap-2 rounded-[4px] border border-border-strong px-5 text-[0.9375rem] font-medium text-text hover:border-text"
            >
              {hero.docsCta}
              <ArrowUpRight aria-hidden="true" size={16} />
            </a>
          </div>
          <p className="mt-8 font-mono text-xs text-muted">{hero.microcopy}</p>
        </div>
        <div className="lg:col-span-6 lg:-mr-6 xl:-mr-10">
          <MarketMesh />
        </div>
      </div>
    </section>
  );
}
