"use client";

import { RotateCcw } from "lucide-react";

// Error boundary for every screen. Names what failed and offers the one next step.
export default function ErrorScreen({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <div role="alert" className="bracketed max-w-[40rem] rounded-md border border-danger/60 bg-surface px-6 py-6">
      <h1 className="text-xl font-semibold">Could not read the cycle log</h1>
      <p className="mt-2 text-sm text-muted">
        The screen failed while loading its data. The bot itself is not affected; this view only reads its log.
      </p>
      <p className="mt-3 font-mono text-xs text-danger">{error.digest ? `ref ${error.digest}` : error.message}</p>
      <button
        type="button"
        onClick={reset}
        className="press mt-5 inline-flex min-h-11 items-center gap-2 rounded-[4px] border border-border-strong px-4 text-sm hover:border-text"
      >
        <RotateCcw aria-hidden="true" size={15} />
        Try Again
      </button>
    </div>
  );
}
