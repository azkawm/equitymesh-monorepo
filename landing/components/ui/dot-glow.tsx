"use client";

import { useRef } from "react";
import { gsap, MOTION_OK, useGSAP } from "@/lib/gsap";

// Hover layer for a .dot-plane section: the dots near the cursor light up silver
// with a soft halo, like the coordinate plane registering the pointer. Same dot grid
// as .dot-plane, masked to a soft circle that follows the mouse. Mouse only
// (touch has no hover), and absent under reduced motion.
export function DotGlow() {
  const ref = useRef<HTMLDivElement>(null);

  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        const layer = ref.current;
        const host = layer?.parentElement;
        if (!layer || !host) return;

        // quickTo eases the spotlight toward the pointer instead of snapping.
        const x = gsap.quickTo(layer, "--mx", { duration: 0.65, ease: "power2.out" });
        const y = gsap.quickTo(layer, "--my", { duration: 0.65, ease: "power2.out" });

        const move = (e: PointerEvent) => {
          if (e.pointerType !== "mouse") return;
          const r = host.getBoundingClientRect();
          x(e.clientX - r.left);
          y(e.clientY - r.top);
        };
        const enter = (e: PointerEvent) => {
          if (e.pointerType !== "mouse") return;
          const r = host.getBoundingClientRect();
          // start at the entry point so the glow never sweeps in from a corner
          gsap.set(layer, { "--mx": e.clientX - r.left, "--my": e.clientY - r.top });
          gsap.to(layer, { autoAlpha: 1, duration: 0.3, ease: "power2.out" });
        };
        const leave = () => gsap.to(layer, { autoAlpha: 0, duration: 0.4, ease: "power2.out" });

        host.addEventListener("pointermove", move);
        host.addEventListener("pointerenter", enter);
        host.addEventListener("pointerleave", leave);
        return () => {
          host.removeEventListener("pointermove", move);
          host.removeEventListener("pointerenter", enter);
          host.removeEventListener("pointerleave", leave);
        };
      });
    },
    { scope: ref },
  );

  return <div ref={ref} aria-hidden="true" className="dot-glow" />;
}
