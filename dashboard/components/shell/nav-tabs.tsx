"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

// One tab per area the API covers (docs/API.md).
const TABS = [
  { href: "/", label: "Overview" },
  { href: "/markets", label: "Markets" },
  { href: "/trades", label: "Trades" },
  { href: "/cycles", label: "Cycles" },
  { href: "/inventory", label: "Inventory" },
];

export function NavTabs() {
  const path = usePathname();
  return (
    <nav aria-label="Sections" className="-mb-px flex gap-1 overflow-x-auto">
      {TABS.map((t) => {
        const active = t.href === "/" ? path === "/" : path.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={`inline-flex min-h-11 shrink-0 items-center border-b-2 px-3 text-sm transition-colors duration-150 ${
              active ? "border-signal text-text" : "border-transparent text-muted hover:text-text"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
    </nav>
  );
}
