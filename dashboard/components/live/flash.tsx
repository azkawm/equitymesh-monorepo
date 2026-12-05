"use client";

import { useState, type ReactNode } from "react";

/**
 * Tints its content for a moment when `value` changes between renders (the page re-renders when a
 * bot cycle lands). `compare` picks the tint: a higher number flashes green, a lower one red;
 * without it the flash is neutral. Nothing flashes on first load.
 */
export function Flash({ value, compare, children, className = "" }: { value: string; compare?: number; children: ReactNode; className?: string }) {
  const [prev, setPrev] = useState({ value, compare });
  const [hit, setHit] = useState<{ n: number; tone: "up" | "down" | "neutral" }>({ n: 0, tone: "neutral" });

  // derived state: compare with the previous render's value (no effect, no extra paint)
  if (prev.value !== value) {
    const tone = compare === undefined || prev.compare === undefined || compare === prev.compare ? "neutral" : compare > prev.compare ? "up" : "down";
    setPrev({ value, compare });
    setHit({ n: hit.n + 1, tone });
  }

  return (
    <span key={hit.n} className={`rounded-[3px] ${hit.n > 0 ? `flash-${hit.tone}` : ""} ${className}`}>
      {children}
    </span>
  );
}
