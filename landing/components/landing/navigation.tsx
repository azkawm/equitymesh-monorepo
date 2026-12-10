"use client";

import { Menu, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { AppCta } from "@/components/ui/app-cta";
import { Wordmark } from "@/components/ui/mesh-mark";
import { hero, nav } from "@/lib/landing-content";

export function Navigation() {
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  const toggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        toggleRef.current?.focus();
      }
    };
    const onResize = () => window.innerWidth >= 900 && setOpen(false);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  return (
    <header
      className={`sticky top-0 z-50 border-b transition-colors duration-150 ${
        open ? "border-border bg-canvas" : scrolled ? "nav-glass border-border" : "border-transparent bg-transparent"
      }`}
    >
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-3 focus:z-10 focus:rounded-[4px] focus:bg-surface-raised focus:px-4 focus:py-3"
      >
        Skip to Content
      </a>
      <nav aria-label="Primary" className="mx-auto flex h-16 max-w-[80rem] items-center justify-between gap-6 px-6 lg:px-16">
        <a href="#top" className="-mx-1 inline-flex min-h-11 items-center px-1" aria-label="EquityMesh, back to top">
          <Wordmark />
        </a>

        <ul className="hidden items-center gap-1 min-[900px]:flex">
          {nav.map((item) => (
            <li key={item.href}>
              <a
                href={item.href}
                className="inline-flex min-h-11 items-center px-3 text-sm text-muted transition-colors duration-150 hover:text-text"
              >
                {item.label}
              </a>
            </li>
          ))}
        </ul>

        <div className="hidden min-[900px]:block">
          <AppCta label={hero.appCta} compact />
        </div>

        <button
          ref={toggleRef}
          type="button"
          className="inline-flex min-h-11 items-center gap-2 rounded-[4px] border border-border-strong px-3 text-sm min-[900px]:hidden"
          aria-expanded={open}
          aria-controls="mobile-menu"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? <X aria-hidden="true" size={18} /> : <Menu aria-hidden="true" size={18} />}
          Menu
        </button>
      </nav>

      <div id="mobile-menu" hidden={!open} className="border-t border-border bg-canvas px-6 pb-6 min-[900px]:hidden">
        <ul className="divide-y divide-border">
          {nav.map((item) => (
            <li key={item.href}>
              <a href={item.href} onClick={() => setOpen(false)} className="flex min-h-12 items-center text-base">
                {item.label}
              </a>
            </li>
          ))}
        </ul>
        <div className="mt-4">
          <AppCta label={hero.appCta} />
        </div>
      </div>
    </header>
  );
}
