import type { ReactNode } from "react";

export function PageHeader({ title, children, aside }: { title: string; children?: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
      <div className="max-w-[44rem]">
        <h1 className="text-3xl font-semibold sm:text-4xl">{title}</h1>
        {children ? <div className="mt-3 text-base text-muted">{children}</div> : null}
      </div>
      {aside}
    </div>
  );
}

/** Panel with a mono title bar, the dashboard's basic container. */
export function Panel({ title, meta, children, className = "" }: { title: string; meta?: ReactNode; children: ReactNode; className?: string }) {
  return (
    // min-w-0: as a grid item, a panel must be allowed to shrink so wide tables scroll inside it
    <section className={`raised min-w-0 rounded-md border border-border bg-surface ${className}`}>
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2">
        <h2 className="font-mono text-[0.8125rem] font-medium tracking-normal text-muted">{title}</h2>
        {meta}
      </div>
      {children}
    </section>
  );
}
