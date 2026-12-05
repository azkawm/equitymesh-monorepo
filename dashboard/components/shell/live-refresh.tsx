"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

type State = "connecting" | "live" | "reconnecting" | "paused";

const LABEL: Record<State, string> = { connecting: "Connecting", live: "Live", reconnecting: "Reconnecting", paused: "Paused" };
const MIN_REFRESH_MS = 5_000;

// Re-renders the page's server data when the bot finishes a cycle (/api/events, docs/API.md).
// Closes the stream while the tab is hidden and catches up once when it comes back.
export function LiveRefresh() {
  const router = useRouter();
  const [state, setState] = useState<State>("connecting");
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
      es = new EventSource("/api/events");
      es.onopen = () => setState("live");
      es.onerror = () => setState("reconnecting"); // EventSource retries on its own
      es.addEventListener("cycle", refresh);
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
    <span className={`inline-flex items-center gap-1.5 ${tone}`} title="Updates when the bot finishes a cycle" role="status">
      <span aria-hidden="true" className={`size-1.5 rounded-full ${state === "live" ? "bg-success" : state === "reconnecting" ? "bg-warning" : "bg-muted"}`} />
      {LABEL[state]}
    </span>
  );
}
