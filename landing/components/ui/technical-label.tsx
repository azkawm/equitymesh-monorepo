import type { ReactNode } from "react";

type Props = { children: ReactNode; className?: string; eyebrow?: boolean };

// Lowercase mono reads as telemetry inside panels. Tracked uppercase is kept for
// section eyebrows only, so it marks structure instead of every label.
export function TechnicalLabel({ children, className = "", eyebrow = false }: Props) {
  const voice = eyebrow ? "text-xs uppercase tracking-[0.08em]" : "text-[0.8125rem] tracking-[0.04em]";
  return <p className={`font-mono font-normal text-muted ${voice} ${className}`}>{children}</p>;
}
