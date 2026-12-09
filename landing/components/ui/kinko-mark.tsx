// Kinko vault-K mark (from the Kinko logo kit, with the K's diagonals starting inside the stem so no
// square cap pokes out). Single-colour: inherits `currentColor`, so callers pick cyan/white/black via text-* classes.
export function KinkoMark({ size = 24, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none" stroke="currentColor" strokeWidth={5} aria-hidden="true" className={className}>
      <circle cx="32" cy="32" r="25" />
      <path d="M32 4v7 M32 53v7 M4 32h7 M53 32h7 M23 20v24" strokeLinecap="square" />
      <path d="M23 32L43.08 18.61 M23 32L43.08 45.39" />
    </svg>
  );
}

// Wordmark: the mark plus "Kinko" in Geist 700 at -0.05em (brand tokens).
export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2 text-[1.125rem] font-bold tracking-[-0.05em] text-text">
      <KinkoMark size={22} className="text-signal" />
      Kinko
    </span>
  );
}
