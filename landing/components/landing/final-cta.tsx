import { ArrowUp, ArrowUpRight } from "lucide-react";
import { DotGlow } from "@/components/ui/dot-glow";
import { KinkoMark } from "@/components/ui/kinko-mark";
import { finalCta, hero, links } from "@/lib/landing-content";

export function FinalCta() {
  return (
    <section aria-labelledby="final-title" className="dot-plane relative border-t border-border">
      <DotGlow />
      <div className="relative mx-auto max-w-[80rem] px-6 py-20 lg:px-16 lg:py-32">
        <KinkoMark size={44} className="text-muted" />
        <h2 id="final-title" className="mt-8 max-w-[52rem] text-[length:var(--text-h2)] font-semibold">
          {finalCta.title}
        </h2>
        <p className="mt-6 max-w-[34rem] text-base text-muted sm:text-lg">{finalCta.body}</p>
        <div className="mt-10 flex flex-wrap gap-3">
          <a
            href="#demo"
            className="press inline-flex min-h-12 items-center gap-2 rounded-[4px] bg-primary px-5 text-[0.9375rem] font-medium text-canvas hover:bg-[#66efff]"
          >
            {hero.primaryCta}
            <ArrowUp aria-hidden="true" size={16} />
          </a>
          <a
            href={links.github}
            className="press inline-flex min-h-12 items-center gap-2 rounded-[4px] border border-border-strong px-5 text-[0.9375rem] font-medium text-text hover:border-text"
          >
            {hero.repoCta}
            <ArrowUpRight aria-hidden="true" size={16} />
          </a>
        </div>
      </div>
    </section>
  );
}
