// EquityMesh fused E/M monogram (approved concept 01, from the EquityMesh logo kit).
// Single-colour: inherits `currentColor`, so callers pick white/cyan/black via text-* classes.
const EM_PATH =
  "M0 0H182L293 117L394 0H443V286H374V119L293 211L207 120V172H63V223H245V286H0Z M63 61V109H199L153 61Z";

export function MeshMark({ size = 24, className }: { size?: number; className?: string }) {
  // size = rendered height; the monogram is 443:286 wide
  return (
    <svg
      width={(size * 443) / 286}
      height={size}
      viewBox="0 0 443 286"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d={EM_PATH} fillRule="nonzero" />
    </svg>
  );
}

export function Wordmark() {
  return (
    <span className="inline-flex items-center gap-2.5 text-[1.0625rem] font-semibold tracking-[-0.03em] text-text">
      <MeshMark size={18} className="text-signal" />
      EquityMesh
    </span>
  );
}
