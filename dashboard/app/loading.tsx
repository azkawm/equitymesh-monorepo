// Shown while a screen reads the cycle log. Says what is loading instead of a bare spinner.
export default function Loading() {
  return (
    <div role="status" aria-live="polite" className="py-16">
      <p className="font-mono text-sm text-muted">
        <span className="animate-pulse motion-reduce:animate-none">▍</span> Reading the cycle log…
      </p>
    </div>
  );
}
