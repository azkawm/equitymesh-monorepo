"use client";

import { useRef } from "react";
import { gsap, MOTION_OK, useGSAP } from "@/lib/gsap";

// A signal line that fills the architecture rail as the reader scrolls through
// it, so the pipeline reads as one flow from issuer console to audit evidence.
// Scrubbed, never pinned: scrolling stays the reader's. Without motion the line
// is simply absent and the grey rail stands alone.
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
