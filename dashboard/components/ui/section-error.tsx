import { TriangleAlert } from "lucide-react";

/** One part of a page failed to load; the rest of the page still renders. */
export function SectionError({ what, error }: { what: string; error: string }) {
  return (
    <div role="alert" className="flex gap-3 px-5 py-5 text-sm">
      <TriangleAlert aria-hidden="true" size={16} className="mt-0.5 shrink-0 text-danger" />
      <div>
        <p className="text-text">Could not load {what}.</p>
        <p className="mt-1 font-mono text-xs text-muted">{error}</p>
      </div>
    </div>
  );
}
