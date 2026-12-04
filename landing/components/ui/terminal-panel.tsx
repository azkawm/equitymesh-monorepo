import type { ReactNode } from "react";

type Props = {
  title: string;
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
  labelledBy?: string;
};

// Framed runtime panel: a path-style title bar and a persistent mode badge.
// No window chrome; this frames the working demo, not a costume terminal.
export function TerminalPanel({ title, badge, children, className = "", labelledBy }: Props) {
  return (
    <section aria-labelledby={labelledBy} className={`bracketed rounded-md border border-border bg-surface ${className}`}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-border px-4 py-2">
        <p className="font-mono text-[0.8125rem] text-muted">{title}</p>
        {badge}
      </div>
      {children}
    </section>
  );
}
