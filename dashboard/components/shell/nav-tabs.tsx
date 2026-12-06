"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";

// One tab per area the API covers (docs/API.md).
const TABS = [
  { href: "/", label: "Overview" },
  { href: "/markets", label: "Markets" },
  { href: "/trades", label: "Trades" },
  { href: "/cycles", label: "Cycles" },
  { href: "/inventory", label: "Inventory" },
  { href: "/agents", label: "Agents" },
];

export function NavTabs() {
  const path = usePathname();
  const navRef = useRef<HTMLElement>(null);
  // the underline slides to the active tab; until it is measured the active tab's own border shows
  const [bar, setBar] = useState<{ left: number; width: number } | null>(null);

  useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const measure = () => {
      const el = nav.querySelector<HTMLElement>('[aria-current="page"]');
      setBar(el ? { left: el.offsetLeft, width: el.offsetWidth } : null);
    };
    // the observer fires once right away, and again when the tabs reflow
    const ro = new ResizeObserver(measure);
    ro.observe(nav);
    return () => ro.disconnect();
  }, [path]);

  return (
    // phones get tighter tabs so all five fit from 360 px; the scroller is only a fallback below that
    <nav ref={navRef} aria-label="Sections" className="relative -mb-px flex overflow-x-auto sm:gap-1">
      {TABS.map((t) => {
        const active = t.href === "/" ? path === "/" : path.startsWith(t.href);
        return (
          <Link
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={`inline-flex min-h-11 shrink-0 items-center border-b-2 px-2 text-[0.8125rem] transition-colors duration-150 sm:px-3 sm:text-sm ${
              active ? `${bar ? "border-transparent" : "border-signal"} text-text` : "border-transparent text-muted hover:text-text"
            }`}
          >
            {t.label}
          </Link>
        );
      })}
      {bar ? (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute bottom-0 h-0.5 bg-signal transition-[left,width] duration-300 ease-[cubic-bezier(0.25,1,0.5,1)] motion-reduce:transition-none"
          style={{ left: bar.left, width: bar.width }}
        />
      ) : null}
    </nav>
  );
}
