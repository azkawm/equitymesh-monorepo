"use client";

import { Pause, Play } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { simulateArbitrage, usd } from "@/lib/demo/amm";
import { gsap, MOTION_OK, useGSAP } from "@/lib/gsap";
import { BUY_VENUE, DEMO_INPUTS, SELL_VENUE } from "@/lib/demo/scenarios";

type Pt = { x: number; y: number };

type Layout = {
  w: number;
  h: number;
  ref: Pt;
  agent: Pt;
  gate: Pt;
  audit: Pt;
  poolA: Pt;
  poolB: Pt;
  cluster: { w: number; h: number; top: number };
  pool: { w: number; h: number };
  legOffset: number; // keeps execution legs off the observation paths
  compact: boolean;
};

const DESKTOP: Layout = {
  w: 560,
  h: 500,
  ref: { x: 280, y: 56 },
  agent: { x: 280, y: 215 },
  gate: { x: 280, y: 335 },
  audit: { x: 280, y: 440 },
  poolA: { x: 110, y: 215 },
  poolB: { x: 450, y: 215 },
  cluster: { w: 172, h: 150, top: 140 },
  pool: { w: 132, h: 58 },
  legOffset: 0,
  compact: false,
};

const MOBILE: Layout = {
  w: 340,
  h: 480,
  ref: { x: 170, y: 40 },
  agent: { x: 170, y: 290 },
  gate: { x: 170, y: 360 },
  audit: { x: 170, y: 440 },
  poolA: { x: 83, y: 180 },
  poolB: { x: 257, y: 180 },
  cluster: { w: 152, h: 132, top: 104 },
  pool: { w: 124, h: 58 },
  legOffset: 18,
  compact: true,
};

const PHASES = [
  { key: "observe", caption: "Agent reads both pools and the reference price" },
  { key: "evaluate", caption: "Agent sizes the trade and sends it to the risk gate" },
  { key: "approve", caption: "Risk gate approves: every policy check passes" },
  { key: "execute", caption: "Two independent legs execute, one per chain" },
  { key: "converge", caption: "Prices converge; the outcome goes to the audit trace" },
] as const;

const PHASE_MS = 1700;
const PULSE_S = 1.4;

function paths(l: Layout) {
  const { ref, agent, gate, audit, poolA, poolB, legOffset: o } = l;
  const ph = l.pool.h / 2;
  const pw = l.pool.w / 2;
  const toAgent = (p: Pt, side: 1 | -1) =>
    l.compact ? `M${p.x} ${p.y + ph} V${agent.y} H${agent.x + side * 26}` : `M${p.x + side * -pw} ${p.y} H${agent.x + side * 26}`;
  return {
    refAgent: `M${ref.x} ${ref.y + 20} V${agent.y - 26}`,
    aAgent: toAgent(poolA, -1),
    bAgent: toAgent(poolB, 1),
    agentGate: `M${agent.x} ${agent.y + 26} V${gate.y - 16}`,
    legA: `M${gate.x - 16} ${gate.y} H${poolA.x - o} V${poolA.y + ph}`,
    legB: `M${gate.x + 16} ${gate.y} H${poolB.x + o} V${poolB.y + ph}`,
    gateAudit: `M${gate.x} ${gate.y + 16} V${audit.y - 18}`,
  };
}

type PathKey = keyof ReturnType<typeof paths>;

const ACTIVE: Record<(typeof PHASES)[number]["key"], PathKey[]> = {
  observe: ["refAgent", "aAgent", "bAgent"],
  evaluate: ["agentGate"],
  approve: [],
  execute: ["legA", "legB"],
  converge: ["gateAudit"],
};

function usePrefersReducedMotion() {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduced;
}

export function MarketMesh() {
  const trade = useMemo(() => simulateArbitrage(DEMO_INPUTS), []);
  const reduced = usePrefersReducedMotion();
  const [phase, setPhase] = useState(0);
  const [userPaused, setUserPaused] = useState(false);
  const [visible, setVisible] = useState(true);
  const [assembled, setAssembled] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const running = assembled && !reduced && !userPaused && visible;

  // Build-in: the two chain clusters start apart (fragmented), slide into place,
  // the agent and gates appear, then the connections draw on. Only after that
  // does the pulse loop start. Parts are pre-hidden in CSS (globals.css, .js
  // [data-mesh-part]) so the server render never flashes the finished mesh.
  useGSAP(
    () => {
      const mm = gsap.matchMedia();
      mm.add(MOTION_OK, () => {
        rootRef.current?.classList.add("mesh-armed");
        const q = gsap.utils.selector(rootRef);
        const tl = gsap.timeline({ defaults: { ease: "power3.out" }, onComplete: () => setAssembled(true) });
        tl.fromTo(
          q('[data-mesh-part="cluster"]'),
          { autoAlpha: 0, x: (_i: number, el: Element) => (el.getAttribute("data-side") === "a" ? -32 : 32) },
          { autoAlpha: 1, x: 0, duration: 0.7 },
          0.15,
        )
          .fromTo(
            q('[data-mesh-part="node"]'),
            { autoAlpha: 0, scale: 0.85, transformOrigin: "50% 50%" },
            { autoAlpha: 1, scale: 1, duration: 0.4, stagger: 0.06 },
            "-=0.35",
          )
          .fromTo(
            q('[data-mesh-part="path"]'),
            {
              autoAlpha: 1,
              strokeDasharray: (_i: number, el: SVGPathElement) => el.getTotalLength(),
              strokeDashoffset: (_i: number, el: SVGPathElement) => el.getTotalLength(),
            },
            {
              strokeDashoffset: 0,
              duration: 0.6,
              stagger: 0.05,
              ease: "power2.inOut",
              // restores the dotted reference line's own dasharray attribute
              clearProps: "strokeDasharray,strokeDashoffset",
            },
            "-=0.15",
          )
          .fromTo(q('[data-mesh-part="label"]'), { autoAlpha: 0 }, { autoAlpha: 1, duration: 0.3 }, "-=0.2");
      });
      mm.add("(prefers-reduced-motion: reduce)", () => setAssembled(true));
    },
    { scope: rootRef },
  );

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.1 });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(() => setPhase((p) => (p + 1) % PHASES.length), PHASE_MS);
    return () => window.clearInterval(id);
  }, [running]);

  // SMIL pulses follow the same pause state as the phase timer.
  useEffect(() => {
    rootRef.current?.querySelectorAll("svg").forEach((svg) => {
      if (running) svg.unpauseAnimations();
      else svg.pauseAnimations();
    });
  }, [running, phase]);

  const shownPhase = reduced ? PHASES.length - 1 : phase;
  const caption = reduced
    ? `${BUY_VENUE} ${usd(trade.buySpotBefore)} and ${SELL_VENUE} ${usd(trade.sellSpotBefore)} converge to about ${usd(trade.buySpotAfter)} after one approved two-leg trade.`
    : assembled
      ? PHASES[shownPhase].caption
      : "Two venues, one asset, no connection between them";

  return (
    <div ref={rootRef} className="bracketed hero-in rounded-md border border-border bg-surface/80 [animation-delay:120ms]">
      <div className="flex min-h-11 items-center justify-between gap-3 border-b border-border px-4 py-1.5">
        <p className="font-mono text-xs font-medium uppercase tracking-[0.06em] text-warning">Simulated market scenario</p>
        {!reduced && (
          <button
            type="button"
            onClick={() => setUserPaused((v) => !v)}
            className="-mr-2 inline-flex min-h-11 items-center gap-1.5 px-2 font-mono text-xs text-muted transition-colors duration-150 hover:text-text"
          >
            {userPaused ? <Play aria-hidden="true" size={14} /> : <Pause aria-hidden="true" size={14} />}
            {userPaused ? "Play" : "Pause"}
            <span className="sr-only"> animation</span>
          </button>
        )}
      </div>

      <figure className="m-0">
        <MeshSvg layout={DESKTOP} phase={shownPhase} trade={trade} reduced={reduced} className="hidden sm:block" />
        <MeshSvg layout={MOBILE} phase={shownPhase} trade={trade} reduced={reduced} className="sm:hidden" />
        <figcaption className="border-t border-border px-4 py-3 text-sm text-muted">
          <span className="font-mono text-xs text-signal tabular">
            {reduced ? "Summary" : assembled ? `${shownPhase + 1}/${PHASES.length}` : "0/5"}
          </span>{" "}
          {caption}
          <span className="sr-only">
            {` Diagram: an agent node reads a pool on ${BUY_VENUE} priced ${usd(trade.buySpotBefore)}, a pool on ${SELL_VENUE} priced ${usd(trade.sellSpotBefore)}, and a reference price of ${usd(DEMO_INPUTS.reference)}. A risk gate approves the trade, one leg buys on ${BUY_VENUE} and one sells on ${SELL_VENUE}, both prices move to about ${usd(trade.buySpotAfter)}, and the result is written to an audit trace. Simulated values.`}
          </span>
        </figcaption>
      </figure>
    </div>
  );
}

type SvgProps = {
  layout: Layout;
  phase: number;
  trade: ReturnType<typeof simulateArbitrage>;
  reduced: boolean;
  className: string;
};

function MeshSvg({ layout: l, phase, trade, reduced, className }: SvgProps) {
  const p = paths(l);
  const key = PHASES[phase].key;
  const active = new Set(ACTIVE[key]);
  const approved = phase >= 2;
  const executed = phase >= 3;
  const converged = phase >= 4;

  const priceA = converged ? trade.buySpotAfter : trade.buySpotBefore;
  const priceB = converged ? trade.sellSpotAfter : trade.sellSpotBefore;

  const stroke = (k: PathKey) => (active.has(k) ? "var(--color-signal)" : "var(--color-border-strong)");

  return (
    <svg viewBox={`0 0 ${l.w} ${l.h}`} className={`h-auto w-full ${className}`} aria-hidden="true" fontFamily="var(--font-mono)">
      {/* paths */}
      {(Object.keys(p) as PathKey[]).map((k) => (
        <path
          key={k}
          id={`${l.compact ? "m" : "d"}-${k}`}
          d={p[k]}
          data-mesh-part="path"
          fill="none"
          stroke={stroke(k)}
          strokeWidth={active.has(k) ? 1.5 : 1}
          strokeDasharray={k === "refAgent" ? "3 4" : undefined}
          style={{ transition: "stroke 200ms" }}
        />
      ))}

      {/* pulses */}
      {!reduced &&
        [...active].map((k) => (
          <circle key={`${key}-${k}`} r="3.5" fill="var(--color-signal)">
            <animateMotion dur={`${PULSE_S}s`} repeatCount="indefinite" begin="0s">
              <mpath href={`#${l.compact ? "m" : "d"}-${k}`} />
            </animateMotion>
          </circle>
        ))}

      {/* chain clusters */}
      {[
        { c: l.poolA, chain: BUY_VENUE, name: "Pool A", price: priceA, before: trade.buySpotBefore, side: "a" },
        { c: l.poolB, chain: SELL_VENUE, name: "Pool B", price: priceB, before: trade.sellSpotBefore, side: "b" },
      ].map(({ c, chain, name, price, before, side }) => (
        <g key={chain} data-mesh-part="cluster" data-side={side}>
          <rect
            x={c.x - l.cluster.w / 2}
            y={l.cluster.top}
            width={l.cluster.w}
            height={l.cluster.h}
            fill="none"
            stroke="var(--color-border)"
            strokeDasharray="2 3"
            rx="4"
          />
          <text x={c.x - l.cluster.w / 2 + 10} y={l.cluster.top + 18} fontSize="11" fill="var(--color-muted)">
            {chain}
          </text>
          <rect
            x={c.x - l.pool.w / 2}
            y={c.y - l.pool.h / 2}
            width={l.pool.w}
            height={l.pool.h}
            rx="4"
            fill="var(--color-surface-raised)"
            stroke={executed && phase === 3 ? "var(--color-signal)" : "var(--color-border-strong)"}
            style={{ transition: "stroke 200ms" }}
          />
          <text x={c.x - l.pool.w / 2 + 12} y={c.y - 6} fontSize="11" fill="var(--color-muted)">
            {name} · Spot
          </text>
          {/* Static summary shows before → after in whole dollars so it fits the pool box. */}
          <text x={c.x - l.pool.w / 2 + 12} y={c.y + 16} fontSize={reduced ? 15 : 17} fontWeight="500" fill="var(--color-text)">
            {reduced ? usd(before, 0) : usd(price)}
            {reduced ? <tspan fill="var(--color-signal)">{` → ${usd(price, 0)}`}</tspan> : null}
          </text>
        </g>
      ))}

      {/* reference */}
      <g data-mesh-part="node">
        <rect x={l.ref.x - 80} y={l.ref.y - 20} width="160" height="40" rx="4" fill="var(--color-canvas)" stroke="var(--color-border-strong)" />
        <text x={l.ref.x} y={l.ref.y + 4} fontSize="12" textAnchor="middle" fill="var(--color-muted)">
          Reference <tspan fill="var(--color-text)">{usd(DEMO_INPUTS.reference)}</tspan>
        </text>
      </g>

      {/* agent */}
      <g data-mesh-part="node">
        <circle cx={l.agent.x} cy={l.agent.y} r="40" fill="var(--color-signal)" opacity={phase <= 1 ? 0.12 : 0.05} style={{ transition: "opacity 300ms" }} />
        <circle cx={l.agent.x} cy={l.agent.y} r="26" fill="var(--color-canvas)" stroke="var(--color-signal)" strokeWidth="1.5" />
        <text x={l.agent.x} y={l.agent.y + 4} fontSize="12" textAnchor="middle" fill="var(--color-text)">
          Agent
        </text>
      </g>

      {/* risk gate */}
      <g data-mesh-part="node">
      <rect
        x={l.gate.x - 11}
        y={l.gate.y - 11}
        width="22"
        height="22"
        transform={`rotate(45 ${l.gate.x} ${l.gate.y})`}
        fill={approved ? "var(--color-success)" : "var(--color-canvas)"}
        stroke={approved ? "var(--color-success)" : "var(--color-border-strong)"}
        style={{ transition: "fill 200ms, stroke 200ms" }}
      />
      <text x={l.gate.x + 12} y={l.gate.y + 30} fontSize="11" fill="var(--color-muted)">
        Risk Gate
      </text>
      <text x={l.gate.x + 12} y={l.gate.y + 45} fontSize="11" fill={approved ? "var(--color-success)" : "var(--color-muted)"}>
        {approved ? "6/6 pass" : "checking"}
      </text>
      </g>

      {/* legs */}
      {!l.compact && (
        <g data-mesh-part="label">
          <text x={(l.gate.x + l.poolA.x) / 2} y={l.gate.y - 8} fontSize="11" textAnchor="middle" fill={executed ? "var(--color-text)" : "var(--color-muted)"}>
            Leg 1 · Buy
          </text>
          <text x={(l.gate.x + l.poolB.x) / 2} y={l.gate.y - 8} fontSize="11" textAnchor="middle" fill={executed ? "var(--color-text)" : "var(--color-muted)"}>
            Leg 2 · Sell
          </text>
        </g>
      )}

      {/* audit */}
      <g data-mesh-part="node">
      <rect
        x={l.audit.x - 80}
        y={l.audit.y - 18}
        width="160"
        height="36"
        rx="4"
        fill="var(--color-canvas)"
        stroke={converged ? "var(--color-signal)" : "var(--color-border-strong)"}
        style={{ transition: "stroke 200ms" }}
      />
      <text x={l.audit.x} y={l.audit.y + 4} fontSize="12" textAnchor="middle" fill={converged ? "var(--color-text)" : "var(--color-muted)"}>
        {converged ? "Audit: Report Written" : "Audit Trace"}
      </text>
      </g>
    </svg>
  );
}
