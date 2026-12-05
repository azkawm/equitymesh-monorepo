// Shown while a screen reads the cycle log: the page's shape, shimmering, instead of a bare spinner.
export default function Loading() {
  return (
    <div role="status" aria-live="polite" className="space-y-8">
      <p className="sr-only">Reading the cycle log…</p>
      <div aria-hidden="true" className="space-y-3">
        <div className="shimmer h-9 w-56 rounded-md" />
        <div className="shimmer h-4 w-96 max-w-full rounded-md" />
      </div>
      <div aria-hidden="true" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="shimmer h-28 rounded-md border border-border" />
        ))}
      </div>
      <div aria-hidden="true" className="grid gap-4 md:grid-cols-2">
        {[0, 1].map((i) => (
          <div key={i} className="shimmer h-56 rounded-md border border-border" />
        ))}
      </div>
    </div>
  );
}
