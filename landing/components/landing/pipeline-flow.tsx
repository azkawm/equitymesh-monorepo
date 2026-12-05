"use client";

import { useRef } from "react";
import { gsap, MOTION_OK, useGSAP } from "@/lib/gsap";

// Fills the architecture rail as the reader scrolls, so the pipeline reads as one flow.
// Scrubbed, never pinned; under reduced motion only the gray rail shows.
export function PipelineFlow({ className }: { className: string }) {
  const ref = useRef<HTMLSpanElement>(null);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        const el = ref.current;
        if (!el) return;
        gsap.fromTo(
          el,
          { scaleY: 0 },
          {
            scaleY: 1,
            ease: "none",
            scrollTrigger: { trigger: el.parentElement, start: "top 75%", end: "bottom 55%", scrub: 0.6 },
          },
        );
      });
    },
    { scope: ref },
  );

  return <span ref={ref} aria-hidden="true" className={`origin-top scale-y-0 motion-reduce:hidden ${className}`} />;
}
