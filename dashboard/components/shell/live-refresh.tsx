"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { withBase } from "@/lib/base-path";

type State = "connecting" | "live" | "reconnecting" | "paused";

const LABEL: Record<State, string> = { connecting: "Connecting", live: "Live", reconnecting: "Reconnecting", paused: "Paused" };
const MIN_REFRESH_MS = 5_000;

// Re-renders the page's server data when the bot finishes a cycle (/api/events, docs/API.md).
// Closes the stream while the tab is hidden and catches up once when it comes back.
export function LiveRefresh() {
  const router = useRouter();
  const [state, setState] = useState<State>("connecting");
  // counts cycle events: restarts the ring that fills until the next cycle is due
  const [beat, setBeat] = useState(0);
  const last = useRef(0);
  const pending = useRef<number | null>(null);

  useEffect(() => {
    let es: EventSource | null = null;

    const refresh = () => {
      const wait = last.current + MIN_REFRESH_MS - Date.now();
      if (wait > 0) {
        pending.current ??= window.setTimeout(() => {
          pending.current = null;
          refresh();
        }, wait);
        return;
      }
      last.current = Date.now();
      router.refresh();
    };

    const open = () => {
      es = new EventSource(withBase("/api/events"));
      es.onopen = () => setState("live");
      es.onerror = () => setState("reconnecting"); // EventSource retries on its own
      es.addEventListener("cycle", () => {
        setBeat((b) => b + 1);
        refresh();
      });
    };
    const close = () => {
      es?.close();
      es = null;
    };
    const onVisibility = () => {
      if (document.hidden) {
        close();
        setState("paused");
      } else {
        setState("connecting");
        open();
        refresh();
      }
    };

    // a tab opened in the background connects when it is first shown (onVisibility)
    if (!document.hidden) open();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      close();
      if (pending.current) window.clearTimeout(pending.current);
    };
  }, [router]);

  const tone = state === "live" ? "text-success" : state === "reconnecting" ? "text-warning" : "text-muted";
  return (
    <span className={`inline-flex items-center gap-1.5 ${tone}`} title="Updates when the bot finishes a cycle (every 15 s)" role="status">
{state === "live" ? (
        // one turn = one bot cycle (15 s); it restarts when the cycle lands
        <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
          <circle cx="7" cy="7" r="5" stroke="currentColor" strokeOpacity="0.25" strokeWidth="2" />
          <circle key={beat} cx="7" cy="7" r="5" pathLength={1} stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="cycle-ring" />
        </svg>
      ) : (
        <span aria-hidden="true" className={`size-1.5 rounded-full ${state === "reconnecting" ? "bg-warning" : "bg-muted"}`} />
      )}
      {LABEL[state]}
    </span>
  );
}
