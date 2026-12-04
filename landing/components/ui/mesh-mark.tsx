// Working mark from the brief: three offset nodes joined through one central
// intersection. Not a final logo; replace public/brand assets when one exists.
export function MeshMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
      <path d="M4 6.5 12 12M20 4.5 12 12M9 20.5 12 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="square" />
      <rect x="9.75" y="9.75" width="4.5" height="4.5" fill="var(--color-signal)" />
      <circle cx="4" cy="6.5" r="2.25" fill="currentColor" />
      <circle cx="20" cy="4.5" r="2.25" fill="currentColor" />
      <circle cx="9" cy="20.5" r="2.25" fill="currentColor" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2.5 text-[1.0625rem] font-semibold tracking-[-0.03em] text-text">
      <MeshMark />
      EquityMesh
    </span>
  );
}
