"use client";

import { useRef, useState, type KeyboardEvent } from "react";
import { SectionHeading } from "@/components/ui/section-heading";
import { TechnicalLabel } from "@/components/ui/technical-label";
import { system } from "@/lib/landing-content";

export function ProtocolFlow() {
  const [active, setActive] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const steps = system.steps;
  const step = steps[active];

  // Roving focus per the WAI-ARIA tabs pattern; arrows cover both orientations.
  const onKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const last = steps.length - 1;
    const next =
      e.key === "ArrowRight" || e.key === "ArrowDown"
        ? (active + 1) % steps.length
        : e.key === "ArrowLeft" || e.key === "ArrowUp"
          ? (active - 1 + steps.length) % steps.length
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? last
              : null;
    if (next === null) return;
    e.preventDefault();
    setActive(next);
    tabs.current[next]?.focus();
  };

  return (
    <section id="system" aria-labelledby="system-title" className="border-y border-border bg-surface">
      <div className="mx-auto max-w-[80rem] px-6 py-20 lg:px-16 lg:py-32">
        <SectionHeading id="system" eyebrow={system.eyebrow} title={system.title} className="max-w-[48rem]" />

        <div
          role="tablist"
          aria-label="Protocol stages"
          aria-orientation="horizontal"
          className="relative mt-14 grid gap-0 md:grid-cols-5"
        >
          {/* rail behind the stage markers */}
          <span aria-hidden="true" className="absolute bottom-6 left-[11.5px] top-6 w-px bg-border-strong md:bottom-auto md:left-3 md:right-3 md:top-6 md:h-px md:w-auto" />
          {steps.map((s, i) => {
            const selected = i === active;
            const done = i < active;
            return (
              <button
                key={s.id}
                ref={(el) => {
                  tabs.current[i] = el;
                }}
                role="tab"
                id={`tab-${s.id}`}
                aria-selected={selected}
                aria-controls={`panel-${s.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActive(i)}
                onKeyDown={onKey}
                className="group relative flex min-h-14 items-start gap-4 py-3 text-left md:flex-col md:gap-5 md:pr-6"
              >
                <span
                  aria-hidden="true"
                  className={`relative z-10 grid size-6 shrink-0 place-items-center rounded-[3px] border font-mono text-[0.6875rem] tabular transition-colors duration-200 ${
                    selected
                      ? "border-signal bg-signal text-canvas"
                      : done
                        ? "border-signal bg-surface text-signal"
                        : "border-border-strong bg-surface text-muted group-hover:border-text"
                  }`}
                >
                  {i + 1}
                </span>
                <span>
                  <span className={`block text-lg font-medium transition-colors duration-200 ${selected ? "text-text" : "text-muted group-hover:text-text"}`}>
                    {s.label}
                  </span>
                  <span className="mt-1 block max-w-[16rem] text-sm text-muted">{s.copy}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div
          role="tabpanel"
          id={`panel-${step.id}`}
          aria-labelledby={`tab-${step.id}`}
          tabIndex={0}
          className="bracketed mt-10 grid gap-8 rounded-md border border-border bg-canvas p-6 md:grid-cols-12 md:p-8"
        >
          {/* keyed on the step so the new content swaps in; the frame stays put */}
          <div key={`copy-${step.id}`} className="swap-in md:col-span-5">
            <TechnicalLabel className="text-signal">
              {String(active + 1).padStart(2, "0")} · {step.visual}
            </TechnicalLabel>
            <h3 className="mt-4 text-2xl font-semibold sm:text-[1.75rem]">{step.heading}</h3>
            <p className="mt-4 text-base text-muted">{step.note}</p>
          </div>
          <dl key={`record-${step.id}`} className="swap-in font-mono text-sm [animation-delay:40ms] md:col-span-6 md:col-start-7">
            {step.record.map((r) => (
              <div key={r.k} className="grid gap-1 border-b border-border py-3 last:border-b-0 sm:grid-cols-[9rem_1fr] sm:gap-4">
                <dt className="text-muted">{r.k}</dt>
                <dd className="min-w-0 break-words text-text">{r.v}</dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
    </section>
  );
}
