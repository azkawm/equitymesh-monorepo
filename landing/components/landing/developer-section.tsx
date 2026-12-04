import { ArrowUpRight } from "lucide-react";
import { Reveal } from "@/components/ui/reveal";
import { SectionHeading } from "@/components/ui/section-heading";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { TechnicalLabel } from "@/components/ui/technical-label";
import { developers, links } from "@/lib/landing-content";
import { PipelineFlow } from "./pipeline-flow";

export function DeveloperSection() {
  return (
    <section id="developers" aria-labelledby="developers-title" className="border-t border-border">
      <div className="mx-auto max-w-[80rem] px-6 py-20 lg:px-16 lg:py-36">
        <div className="grid gap-12 lg:grid-cols-12 lg:gap-8">
          <SectionHeading id="developers" eyebrow={developers.eyebrow} title={developers.title} className="lg:col-span-5">
            <p>{developers.body}</p>
          </SectionHeading>

          <Reveal className="lg:col-span-7">
            <figure className="m-0">
              <ol aria-label="Architecture pipeline, in order" className="relative">
                <span aria-hidden="true" className="absolute bottom-6 left-[11px] top-6 w-px bg-border-strong" />
                <PipelineFlow className="absolute bottom-6 left-[11px] top-6 w-px bg-signal" />
                {developers.modules.map((m, i) => (
                  <li key={m.name} className="relative grid grid-cols-[1.5rem_1fr] gap-4 py-2.5 sm:grid-cols-[1.5rem_1fr_auto]">
                    <span
                      aria-hidden="true"
                      className={`relative z-10 mt-1.5 grid size-6 place-items-center rounded-[3px] border bg-canvas font-mono text-[0.6875rem] tabular ${
                        m.status === "live" ? "border-signal text-signal" : m.status === "partial" ? "border-warning text-warning" : "border-dashed border-border-strong text-muted"
                      }`}
                    >
                      {i + 1}
                    </span>
                    <span className="min-w-0">
                      <span className={`block text-lg font-medium ${m.status === "planned" ? "text-muted" : "text-text"}`}>{m.name}</span>
                      <span className="block break-words font-mono text-xs text-muted">{m.where}</span>
                    </span>
                    <span className="col-start-2 sm:col-start-auto sm:pt-1.5">
                      <StatusIndicator status={m.status} />
                    </span>
                  </li>
                ))}
              </ol>
              <figcaption className="mt-6 rounded-[4px] border border-dashed border-border-strong px-4 py-3 text-sm text-muted">
                {developers.readPath}
              </figcaption>
            </figure>
          </Reveal>
        </div>

        <div className="mt-16 grid gap-8 lg:grid-cols-12">
          <div className="min-w-0 lg:col-span-7">
            <div className="rounded-md border border-border bg-surface">
              <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
                <p className="font-mono text-[0.8125rem] text-muted">Illustrative Interface</p>
                <p className="font-mono text-xs text-warning">Not Published</p>
              </div>
              <pre className="overflow-x-auto whitespace-pre-wrap break-words p-4 font-mono sm:whitespace-pre text-[0.8125rem] leading-relaxed text-text sm:p-6" tabIndex={0} aria-label="Illustrative SDK interface">
                <code>{developers.code}</code>
              </pre>
            </div>
            <p className="mt-3 text-sm text-muted">{developers.codeLabel}</p>
          </div>
          <div className="lg:col-span-4 lg:col-start-9 lg:self-end">
            <TechnicalLabel>Today</TechnicalLabel>
            <p className="mt-3 text-base text-muted">
              The working interface is the bot itself: TypeScript, viem, a JSON line per cycle. The architecture doc covers contracts, policies and the log format.
            </p>
            <a
              href={links.architecture}
              className="press mt-6 inline-flex min-h-12 items-center gap-2 rounded-[4px] border border-border-strong px-5 text-[0.9375rem] font-medium text-text hover:border-text"
            >
              {developers.cta}
              <ArrowUpRight aria-hidden="true" size={16} />
            </a>
          </div>
        </div>
      </div>
    </section>
  );
}
