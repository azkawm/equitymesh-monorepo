import Link from "next/link";
import { WINDOWS } from "@/lib/api/client";
import type { Window } from "@/lib/api/types";

/** Time-window selector as plain links (works without JS; every view has a URL). */
export function WindowPicker({ value, href }: { value: Window; href: (w: Window) => string }) {
  return (
    <nav aria-label="Time window" className="flex flex-wrap gap-1">
      {WINDOWS.map((w) => (
        <Link
          key={w}
          href={href(w)}
          aria-current={w === value ? "true" : undefined}
          className={`press inline-flex min-h-11 items-center rounded-[4px] border px-3 font-mono text-xs ${
            w === value ? "border-signal bg-surface-raised text-text" : "border-border-strong text-muted hover:text-text"
          }`}
        >
          {w === "all" ? "All" : w}
        </Link>
      ))}
    </nav>
  );
}
