"use client";

import { CircleAlert, CircleCheck, CircleX, LogIn, LogOut, Plus, Send } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { withBase } from "@/lib/base-path";
import type { TranscriptItem } from "@/lib/server/assistant/transcript";
import type { PendingView } from "@/lib/server/assistant/turn";

type ConversationRef = { id: string; title: string; updatedAt: string };
type Props = {
  /** null: a guest (not signed in), questions only */
  user: { name: string; role: "operator" | "viewer" } | null;
  conversations: ConversationRef[];
  conversationId: string | null;
  initialItems: TranscriptItem[];
  /** false when the server has no OpenRouter key */
  enabled: boolean;
};

const EXAMPLES = {
  viewer: ["How much did we make today?", "How is the NVDA gap trending?", "Is the bot healthy?"],
  operator: ["How much did we make today?", "Is the bot healthy?", "Only trade ZM above 3 mUSDT for an hour", "Pause Unichain Sepolia"],
};

type StreamEvent = { type: "delta"; text: string } | { type: "reset" } | { type: "status"; text: string };

/** POST a chat turn and read its server-sent events; resolves with the stored result. */
async function streamChat(body: unknown, onEvent: (e: StreamEvent) => void): Promise<{ conversationId: string }> {
  const res = await fetch(withBase("/api/assistant/chat"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("text/event-stream")) {
    // refusals (sign-in, limits) come back as plain JSON with their status
    const data = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(data?.error ?? `request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let result: { conversationId: string } | null = null;
  let failure: string | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let end: number;
    while ((end = buf.indexOf("\n\n")) >= 0) {
      const block = buf.slice(0, end);
      buf = buf.slice(end + 2);
      if (!block.startsWith("data: ")) continue;
      const ev = JSON.parse(block.slice(6)) as StreamEvent | { type: "done"; result: { conversationId: string } } | { type: "error"; message: string };
      if (ev.type === "done") result = ev.result;
      else if (ev.type === "error") failure = ev.message;
      else onEvent(ev);
    }
  }
  if (failure) throw new Error(failure);
  if (!result) throw new Error("the answer was cut off; reload to see what was saved");
  return result;
}

async function post<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) throw new Error(data?.error ?? `request failed (${res.status})`);
  return data as T;
}

export function AssistantChat({ user, conversations: initialConversations, conversationId: initialId, initialItems, enabled }: Props) {
  const role = user?.role ?? "viewer";
  const router = useRouter();
  const [conversationId, setConversationId] = useState(initialId);
  const [conversations, setConversations] = useState(initialConversations);
  const [items, setItems] = useState<TranscriptItem[]>(initialItems);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<null | "thinking" | "applying">(null);
  // the reply as it streams in, and what the assistant is doing before the first words arrive
  const [streamText, setStreamText] = useState("");
  const [streamStatus, setStreamStatus] = useState<string | null>(null);
  // smooth reveal: tokens arrive in bursts; the shown length eases toward what has arrived
  const [shown, setShown] = useState(0);
  const fullLen = useRef(0);
  const shownLen = useRef(0);
  const frame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);

  function startReveal() {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const tick = () => {
      const target = fullLen.current;
      if (shownLen.current !== target) {
        // a big backlog moves fast, the last few characters slow down; reduced motion shows it at once
        const next = reduce || shownLen.current > target ? target : Math.min(target, shownLen.current + Math.max(2, Math.ceil((target - shownLen.current) * 0.12)));
        shownLen.current = next;
        setShown(next);
      }
      frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
  }

  /** Waits (at most 3 s) until everything that arrived is on screen, so the saved reply replaces it without a jump. */
  async function revealFinished() {
    const t0 = Date.now();
    while (shownLen.current < fullLen.current && Date.now() - t0 < 3000) await new Promise((r) => setTimeout(r, 30));
  }
  const [error, setError] = useState<string | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [items, busy]);

  // one line tall like the Send button; grows with the text up to 10rem, then scrolls
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 160)}px`;
  }, [draft]);

  async function reload(id: string) {
    const [conv, list] = await Promise.all([
      fetch(withBase(`/api/assistant/conversations/${id}`), { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ items: TranscriptItem[] }>) : null)),
      fetch(withBase("/api/assistant/conversations"), { cache: "no-store" }).then((r) => (r.ok ? (r.json() as Promise<{ items: ConversationRef[] }>) : null)),
    ]);
    if (conv) setItems(conv.items);
    if (list) setConversations(list.items);
  }

  async function send(e?: FormEvent) {
    e?.preventDefault();
    const message = draft.trim();
    if (!message || busy) return;
    setBusy("thinking");
    setError(null);
    setDraft("");
    // shown right away; replaced by the stored transcript once the server answers
    setItems((xs) => [...xs, { type: "user", id: -Date.now(), text: message, at: new Date().toISOString() }]);
    fullLen.current = 0;
    shownLen.current = 0;
    setShown(0);
    startReveal();
    try {
      const out = await streamChat({ conversationId: conversationId ?? undefined, message }, (ev) => {
        if (ev.type === "delta") {
          setStreamStatus(null);
          fullLen.current += ev.text.length;
          setStreamText((t) => t + ev.text);
        } else if (ev.type === "reset") {
          fullLen.current = 0;
          setStreamText("");
        } else if (ev.type === "status") setStreamStatus(ev.text);
      });
      await revealFinished();
      // the stored transcript replaces the streamed text only once it is loaded, so nothing jumps
      if (out.conversationId !== conversationId) {
        setConversationId(out.conversationId);
        router.replace(`/assistant?c=${out.conversationId}`, { scroll: false });
      }
      await reload(out.conversationId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "the assistant could not answer");
      if (conversationId) await reload(conversationId);
    } finally {
      cancelAnimationFrame(frame.current);
      fullLen.current = 0;
      shownLen.current = 0;
      setShown(0);
      setStreamText("");
      setStreamStatus(null);
      setBusy(null);
      inputRef.current?.focus();
    }
  }

  async function decide(p: PendingView, action: "confirm" | "cancel") {
    if (!conversationId || busy) return;
    setBusy(action === "confirm" && p.confirms + 1 >= p.confirmsNeeded ? "applying" : "thinking");
    setError(null);
    try {
      await post(withBase(`/api/assistant/${action}`), { pendingId: p.id });
    } catch (err) {
      setError(err instanceof Error ? err.message : "the change could not be handled");
    } finally {
      await reload(conversationId);
      setBusy(null);
    }
  }

  async function signOut() {
    await fetch(withBase("/api/auth/logout"), { method: "POST" }).catch(() => null);
    router.replace("/login");
    router.refresh();
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void send();
    }
  }

  const pick = (id: string | null) => router.push(id ? `/assistant?c=${id}` : "/assistant");

  return (
    // desktop: the chat spans both rows, the account sits in the bottom-left cell, level with the chat's bottom;
    // phones: list, chat, then account, in page order
    // desktop: one screen tall (100 px header, 40 px top padding, 24 px gap to the 65 px footer; the
    // -mb-14 pulls the footer from the page's usual 80 px up to 24 px); chat and list scroll inside
    <div className="grid gap-6 lg:-mb-14 lg:h-[calc(100dvh-229px)] lg:min-h-[28rem] lg:grid-cols-[16rem_1fr] lg:grid-rows-[1fr_auto]">
      {/* conversations: a list on wide screens, a picker on phones */}
      <aside aria-label="Conversations" className="min-w-0 lg:col-start-1 lg:row-start-1 lg:min-h-0 lg:overflow-y-auto">
        <div className="flex items-center justify-between gap-3">
          <h1 className="text-2xl font-semibold">Assistant</h1>
          <button type="button" onClick={() => pick(null)} className="press inline-flex min-h-11 items-center gap-1.5 rounded-[4px] border border-border-strong px-3 text-sm hover:border-text">
            <Plus aria-hidden="true" size={15} />
            New
          </button>
        </div>
        <label className="mt-4 block lg:hidden">
          <span className="sr-only">Conversation</span>
          <select
            value={conversationId ?? ""}
            onChange={(e) => pick(e.target.value || null)}
            className="block min-h-11 w-full rounded-[4px] border border-border-strong bg-surface pl-3 pr-10 text-sm"
          >
            <option value="">New conversation</option>
            {conversations.map((c) => (
              <option key={c.id} value={c.id}>
                {c.title}
              </option>
            ))}
          </select>
        </label>
        <ul className="mt-4 hidden space-y-1 lg:block">
          {conversations.length === 0 ? <li className="text-sm text-muted">No conversations yet.</li> : null}
          {conversations.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => pick(c.id)}
                aria-current={c.id === conversationId ? "page" : undefined}
                className={`block min-h-11 w-full truncate rounded-[4px] px-3 text-left text-sm ${c.id === conversationId ? "bg-surface-raised text-text" : "text-muted hover:text-text"}`}
              >
                {c.title}
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <section aria-label="Chat" className="flex min-h-[60vh] min-w-0 flex-col lg:min-h-0 rounded-md border border-border bg-surface lg:col-start-2 lg:row-span-2 lg:row-start-1">
        {/* busy while a reply streams: screen readers announce the finished answer once, not every fragment */}
        <div className="relative min-h-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6" aria-live="polite" aria-busy={busy !== null}>
          {!enabled ? (
            <p className="rounded-[4px] border border-warning/60 px-4 py-3 text-sm text-warning">
              The assistant is off on this server: no model key is configured. The operator enables it in ops.env (deploy/README.md).
            </p>
          ) : null}
          {items.length === 0 ? (
            <div className="space-y-3">
              <p className="text-sm text-muted">
                Ask about profit, gaps, trades, inventory or health.
                {role === "operator"
                  ? " You can also change the minimum profit, the minimum gap, and pause or focus chains; every change waits for your confirmation."
                  : user
                    ? " Your account can ask questions; changes need an operator."
                    : " Changing settings needs an operator to sign in."}
              </p>
              <ul className="flex flex-wrap gap-2">
                {EXAMPLES[role].map((q) => (
                  <li key={q}>
                    <button type="button" onClick={() => (setDraft(q), inputRef.current?.focus())} className="min-h-11 rounded-[4px] border border-border-strong px-3 text-left text-sm hover:border-text">
                      {q}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {items.map((it) => {
            if (it.type === "user")
              return (
                <div key={it.id} className="ml-auto max-w-[85%] rounded-md bg-surface-raised px-4 py-3">
                  <p className="sr-only">You said:</p>
                  <p className="whitespace-pre-wrap text-sm">{it.text}</p>
                </div>
              );
            if (it.type === "assistant")
              return (
                <div key={it.id} className="max-w-[92%]">
                  <p className="font-mono text-xs text-muted">Assistant</p>
                  <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed">{it.text}</p>
                </div>
              );
            if (it.type === "pending") return <PendingCard key={it.id} p={it.pending} canDecide={role === "operator"} busy={busy !== null} onDecide={decide} />;
            return <ResultCard key={it.id} status={it.status} lines={it.lines} />;
          })}

          {busy === "thinking" && shown > 0 ? (
            <div className="max-w-[92%]">
              <p className="font-mono text-xs text-muted">Assistant</p>
              <p className="stream-caret mt-1 whitespace-pre-wrap text-sm leading-relaxed">{streamText.slice(0, shown)}</p>
            </div>
          ) : busy ? (
            <p role="status" className="font-mono text-xs text-muted">
              {busy === "applying" ? "Applying the change and checking that the bot picked it up (up to 20 s)…" : `${streamStatus ?? "Thinking"}…`}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="flex items-start gap-2 text-sm text-danger">
              <CircleAlert aria-hidden="true" size={16} className="mt-0.5 shrink-0" />
              {error}
            </p>
          ) : null}
          <div ref={endRef} />
        </div>

        <form onSubmit={send} className="flex items-end gap-2 border-t border-border p-3">
          <label className="min-w-0 flex-1">
            <span className="sr-only">Message</span>
            <textarea
              ref={inputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onKey}
              rows={1}
              maxLength={2000}
              disabled={!enabled}
              placeholder={enabled ? "Ask about the bot… (Enter to send, Shift+Enter for a new line)" : "The assistant is off"}
              className="block min-h-11 w-full resize-none rounded-[4px] border border-border-strong bg-canvas px-3 py-[11px] text-sm leading-5"
            />
          </label>
          <button
            type="submit"
            disabled={!enabled || busy !== null || !draft.trim()}
            className="press inline-flex min-h-11 items-center gap-1.5 rounded-[4px] bg-primary px-4 font-medium text-canvas disabled:opacity-50"
          >
            <Send aria-hidden="true" size={15} />
            Send
          </button>
        </form>
      </section>

      <div className="flex items-center justify-between gap-3 border-t border-border pt-4 text-sm lg:col-start-1 lg:row-start-2">
        {user ? (
          <>
            <span className="min-w-0 truncate">
              {user.name} <span className="font-mono text-xs text-muted">{user.role}</span>
            </span>
            <button type="button" onClick={signOut} className="inline-flex min-h-11 items-center gap-1.5 text-muted hover:text-text">
              <LogOut aria-hidden="true" size={15} />
              Sign Out
            </button>
          </>
        ) : (
          <>
            <span className="min-w-0 truncate">
              Guest <span className="font-mono text-xs text-muted">questions only</span>
            </span>
            <Link href="/login?next=/assistant" className="inline-flex min-h-11 items-center gap-1.5 text-muted hover:text-text">
              <LogIn aria-hidden="true" size={15} />
              Sign In
            </Link>
          </>
        )}
      </div>
    </div>
  );
}

function PendingCard({ p, canDecide, busy, onDecide }: { p: PendingView; canDecide: boolean; busy: boolean; onDecide: (p: PendingView, a: "confirm" | "cancel") => void }) {
  const open = p.status === "pending";
  const second = p.confirmsNeeded > 1 && p.confirms >= 1;
  return (
    <div className={`rounded-md border px-4 py-3 ${open ? "border-warning/60" : "border-border"}`}>
      <p className="font-mono text-xs text-muted">{open ? (p.summaries.length > 1 ? `Proposed: ${p.summaries.length} changes` : "Proposed change") : `Proposed change: ${p.status}`}</p>
      <ul className="mt-2 space-y-1 text-sm">
        {p.summaries.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      {p.reason ? <p className="mt-2 text-xs text-muted">Reason: {p.reason}</p> : null}
      {open && canDecide ? (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <button type="button" disabled={busy} onClick={() => onDecide(p, "confirm")} className="press inline-flex min-h-11 items-center rounded-[4px] bg-warning px-4 font-medium text-canvas disabled:opacity-50">
            {second ? "Confirm Again to Apply" : p.confirmsNeeded > 1 ? "Confirm (1 of 2)" : "Confirm"}
          </button>
          <button type="button" disabled={busy} onClick={() => onDecide(p, "cancel")} className="inline-flex min-h-11 items-center rounded-[4px] border border-border-strong px-4 text-sm hover:border-text disabled:opacity-50">
            Cancel
          </button>
          {second ? <span className="text-xs text-warning">This changes several settings or resets them all; confirm once more.</span> : null}
          <span className="text-xs text-muted">Expires at {p.expiresAt.slice(11, 16)} UTC</span>
        </div>
      ) : null}
    </div>
  );
}

function ResultCard({ status, lines }: { status: string; lines: string[] }) {
  const ok = status === "done";
  const Icon = ok ? CircleCheck : status === "cancelled" ? CircleX : CircleAlert;
  return (
    <div className={`rounded-md border px-4 py-3 text-sm ${ok ? "border-success/50" : status === "cancelled" ? "border-border" : "border-danger/60"}`}>
      <p className={`flex items-center gap-1.5 font-mono text-xs ${ok ? "text-success" : status === "cancelled" ? "text-muted" : "text-danger"}`}>
        <Icon aria-hidden="true" size={14} />
        {ok ? "Applied" : status === "cancelled" ? "Cancelled" : "Not fully applied"}
      </p>
      <ul className="mt-2 space-y-1">
        {lines.map((l, i) => (
          <li key={i}>{l}</li>
        ))}
      </ul>
    </div>
  );
}
