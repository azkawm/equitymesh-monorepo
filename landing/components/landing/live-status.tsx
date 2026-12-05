"use client";

import { ArrowUpRight } from "lucide-react";
import { useEffect, useState } from "react";
import { StatusIndicator } from "@/components/ui/status-indicator";
import { TechnicalLabel } from "@/components/ui/technical-label";
import { links, live } from "@/lib/landing-content";
import { toLiveView, type LiveHealth, type LiveStatus, type LiveTrade, type LiveView } from "@/lib/live";

const REFRESH_MS = 60_000;

type State = { kind: "loading" } | { kind: "error" } | { kind: "ok"; view: LiveView; at: Date };

async function getJson<T>(path: string, signal: AbortSignal): Promise<T> {
  const res = await fetch(`${links.api}${path}`, { signal, cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

// The bot as it runs now, read in the browser from the public API (CORS *). Refreshes every
// minute while the tab is visible. On any failure it says so instead of showing stale or made-up
// numbers; the static trade evidence above does not depend on it.
export function LiveStatusPanel() {
  const [state, setState] = useState<State>({ kind: "loading" });

  useEffect(() => {
    let ctrl: AbortController | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const load = async () => {
      ctrl?.abort();
      const mine = new AbortController();
      ctrl = mine;
      const signal = AbortSignal.any([mine.signal, AbortSignal.timeout(10_000)]);
      try {
        const [status, health, trades] = await Promise.all([
          getJson<LiveStatus>("/api/status", signal),
          getJson<LiveHealth>("/api/health", signal),
          getJson<{ items: LiveTrade[] }>("/api/trades?mode=LIVE&limit=1", signal),
        ]);
        setState({ kind: "ok", view: toLiveView(status, health, trades.items[0] ?? null), at: new Date() });
      } catch {
        if (mine.signal.aborted) return; // replaced by a newer load, hidden or unmounted
        setState({ kind: "error" });
      }
    };
    const start = () => {
      void load();
      timer = setInterval(() => void load(), REFRESH_MS);
    };
    const stop = () => {
      if (timer) clearInterval(timer);
      timer = null;
      ctrl?.abort();
    };
    const onVisibility = () => (document.hidden ? stop() : start());

    if (!document.hidden) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <div className="mt-10 rounded-[4px] border border-border bg-surface">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
        <div className="flex items-center gap-3">
          <TechnicalLabel>{live.title}</TechnicalLabel>
          {state.kind === "ok" ? <StatusIndicator status="live" label="Live" /> : null}
          {state.kind === "error" ? <StatusIndicator status="warning" label="Unavailable" /> : null}
        </div>
        <div className="flex items-center gap-4">
          {state.kind === "ok" ? (
            <span className="font-mono text-xs text-muted tabular">updated {state.at.toISOString().slice(11, 19)} UTC</span>
          ) : null}
          <a href={live.more.href} className="inline-flex min-h-11 items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline">
            {live.more.label}
            <ArrowUpRight aria-hidden="true" size={15} />
          </a>
        </div>
      </div>

      {/* polite: announces when the panel loads or fails, not on every quiet refresh */}
      <div role="status" aria-live="polite" aria-busy={state.kind === "loading"}>
        {state.kind === "loading" ? <p className="px-5 py-5 text-sm text-muted">Reading the bot&apos;s latest cycle…</p> : null}
        {state.kind === "error" ? <p className="px-5 py-5 text-sm text-muted">{live.unavailable}</p> : null}
        {state.kind === "ok" ? (
          <>
            <dl className="grid grid-cols-1 gap-x-8 px-5 sm:grid-cols-2 lg:grid-cols-3">
              {state.view.rows.map((r) => (
                <div key={r.k} className="border-b border-border py-3">
                  <dt className="font-mono text-xs text-muted">{r.k}</dt>
                  <dd
                    className={`mt-1 text-base tabular ${
                      r.tone === "success" ? "text-success" : r.tone === "warning" ? "text-warning" : r.tone === "danger" ? "text-danger" : "text-text"
                    }`}
                  >
                    {r.v}
                  </dd>
                </div>
              ))}
            </dl>
            {state.view.simulated ? <p className="px-5 py-4 text-sm text-warning">{live.simulated}</p> : <div className="h-4" />}
          </>
        ) : null}
      </div>
    </div>
  );
}
