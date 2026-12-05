import { ArrowDown } from "lucide-react";
import { capabilities } from "@/lib/landing-content";

export function CapabilityStrip() {
  return (
    <nav aria-label="Capabilities" className="border-y border-border bg-canvas">
      <ul className="mx-auto grid max-w-[80rem] divide-y divide-border lg:grid-cols-3 lg:divide-x lg:divide-y-0 lg:px-16">
        {capabilities.map((c, i) => (
          <li key={c.label}>
            <a
              href={c.href}
              className="group flex min-h-11 items-start gap-4 px-6 py-5 transition-colors duration-150 hover:bg-surface sm:py-6 lg:px-6"
            >
              <span className="pt-px font-mono text-xs text-muted tabular">{String(i + 1).padStart(2, "0")}</span>
              <span className="min-w-0 flex-1">
                <span className="block font-mono text-xs font-medium tracking-[0.08em] text-text">{c.label}</span>
                <span className="mt-1.5 block text-sm text-muted">{c.detail}</span>
              </span>
              <ArrowDown
                aria-hidden="true"
                size={15}
                className="mt-0.5 shrink-0 text-muted transition-colors duration-150 group-hover:text-signal"
              />
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
