import { ArrowUpRight } from "lucide-react";
import { links } from "@/lib/landing-content";

type Props = {
  label: string;
  compact?: boolean;
  /** Destination; defaults to the app. Null renders an inert "Coming soon" label. */
  href?: string | null;
};

// Product surfaces that are not built yet stay visible but inert until a real URL exists.
export function AppCta({ label, compact = false, href = links.app }: Props) {
  const size = compact ? "min-h-11 px-3.5 text-sm" : "min-h-12 px-5 text-[0.9375rem]";
  if (href) {
    return (
      <a href={href} className={`press inline-flex items-center gap-2 rounded-[4px] border border-border-strong font-medium text-text hover:border-text ${size}`}>
        {label}
        <ArrowUpRight aria-hidden="true" size={16} />
      </a>
    );
  }
  return (
    <span
      role="link"
      aria-disabled="true"
      className={`inline-flex cursor-not-allowed items-center gap-2.5 rounded-[4px] border border-dashed border-border-strong font-medium text-muted ${size}`}
    >
      {label}
      <span className="font-mono text-[0.6875rem] uppercase tracking-[0.06em] text-warning">Coming soon</span>
    </span>
  );
}
