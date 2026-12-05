"use client";

import { useEffect, useRef, useState } from "react";

/** Measured width of a container, so charts render at real pixel size (text never scales). */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Round time ticks for a domain: about 4 to 8 across the axis. */
export function ticksFor([from, to]: [number, number]): number[] {
  const span = to - from;
  const step =
    span <= 2 * HOUR ? 15 * MIN : span <= 8 * HOUR ? HOUR : span <= 2 * DAY ? 6 * HOUR : span <= 10 * DAY ? DAY : span <= 45 * DAY ? 7 * DAY : 30 * DAY;
  const out: number[] = [];
  for (let t = Math.ceil(from / step) * step; t <= to; t += step) out.push(t);
  return out;
}

/** Tick label: clock time inside a day, the date beyond it (UTC). */
export function hhmmOrDate(t: number, [from, to]: [number, number]): string {
  const iso = new Date(t).toISOString();
  return to - from <= 2 * DAY ? iso.slice(11, 16) : iso.slice(5, 10);
}
