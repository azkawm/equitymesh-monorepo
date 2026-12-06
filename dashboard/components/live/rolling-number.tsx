"use client";

import { useEffect, useRef, useState } from "react";

type Props = {
  value: number;
  decimals?: number;
  prefix?: string;
  suffix?: string;
  /** show "+" on positive values */
  signed?: boolean;
  durationMs?: number;
  className?: string;
};

const fmt = (v: number, decimals: number, signed: boolean) => {
  const s = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  const zero = Number(Math.abs(v).toFixed(decimals)) === 0;
  return `${v < 0 && !zero ? "−" : signed && v > 0 && !zero ? "+" : ""}${s}`;
};

/**
 * A number that counts to its new value when the data changes (and up from zero on load).
 * Screen readers get the final value only; reduced motion jumps straight to it.
 */
export function RollingNumber({ value, decimals = 0, prefix = "", suffix = "", signed = false, durationMs = 800, className = "" }: Props) {
  const [shown, setShown] = useState(0);
  const from = useRef(0);

  useEffect(() => {
    const start = from.current;
    if (start === value) return;
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0;
    const t0 = performance.now();
    const step = (now: number) => {
      const p = reduce ? 1 : Math.min(1, (now - t0) / durationMs);
      const eased = 1 - Math.pow(1 - p, 4); // ease-out-quart
      const v = start + (value - start) * eased;
      from.current = v;
      setShown(v);
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, durationMs]);

  const final = `${prefix}${fmt(value, decimals, signed)}${suffix}`;
  return (
    <span className={`tabular ${className}`}>
      <span aria-hidden="true">
        {prefix}
        {fmt(shown, decimals, signed)}
        {suffix}
      </span>
      {/* not selectable: copying the number would otherwise give it twice */}
      <span className="sr-only select-none">{final}</span>
    </span>
  );
}
