import type { ReactNode } from "react";
import { TechnicalLabel } from "./technical-label";

type Props = {
  id: string;
  eyebrow: string;
  title: string;
  children?: ReactNode;
  className?: string;
};

export function SectionHeading({ id, eyebrow, title, children, className = "" }: Props) {
  return (
    <header className={className}>
      <TechnicalLabel eyebrow className="mb-5 text-signal">
        {eyebrow}
      </TechnicalLabel>
      <h2 id={`${id}-title`} className="text-[length:var(--text-h2)] font-semibold">
        {/* Each sentence starts its own line, so two-part headlines never break mid-thought. */}
        {title.split(/(?<=\.)\s+/).map((sentence, i) => (
          <span key={sentence} className="block">
            {i > 0 ? " " : null}
            {sentence}
          </span>
        ))}
      </h2>
      {children ? <div className="mt-6 max-w-[38rem] text-base text-muted sm:text-lg">{children}</div> : null}
    </header>
  );
}
