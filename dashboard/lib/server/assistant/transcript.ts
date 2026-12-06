import { listMessages, listPending, type Db, type PendingChange } from "@equitymesh/db";
import type { PendingView } from "./turn";
import type { Proposal } from "./tools";

// What the chat UI shows for a conversation: the user's and the assistant's text (tool plumbing and
// model-only notes left out), proposal cards with their current state, and change results.

export type TranscriptItem =
  | { type: "user"; id: number; text: string; at: string }
  | { type: "assistant"; id: number; text: string; at: string }
  | { type: "pending"; id: number; pending: PendingView; at: string }
  | { type: "result"; id: number; pendingId: string; status: string; lines: string[]; at: string };

export const pendingView = (p: PendingChange<Proposal>): PendingView => ({
  id: p.id,
  summaries: p.commands.map((c) => c.summary),
  reason: p.reason,
  confirmsNeeded: p.confirmsNeeded,
  confirms: p.confirms,
  // an unanswered proposal past its time shows as expired even before anyone touches it
  status: p.status === "pending" && Date.parse(p.expiresAt) < Date.now() ? "expired" : p.status,
  expiresAt: p.expiresAt,
});

/* eslint-disable @typescript-eslint/no-explicit-any -- stored message bodies are JSON */
export async function transcript(db: Db, conversationId: string): Promise<TranscriptItem[]> {
  const [messages, pendings] = await Promise.all([listMessages(db, conversationId), listPending(db, conversationId)]);
  const byId = new Map(pendings.map((p) => [p.id, p as PendingChange<Proposal>]));
  const out: TranscriptItem[] = [];
  for (const m of messages) {
    const b = m.body as any;
    if (m.kind === "chat") {
      if (b._ui === "hidden" || typeof b.content !== "string" || !b.content.trim()) continue;
      if (b.role === "user") out.push({ type: "user", id: m.id, text: b.content, at: m.createdAt });
      else if (b.role === "assistant" && !b.tool_calls) out.push({ type: "assistant", id: m.id, text: b.content, at: m.createdAt });
    } else if (b.type === "pending" && byId.has(b.pendingId)) {
      out.push({ type: "pending", id: m.id, pending: pendingView(byId.get(b.pendingId)!), at: m.createdAt });
    } else if (b.type === "result") {
      out.push({ type: "result", id: m.id, pendingId: b.pendingId, status: b.status, lines: b.lines, at: m.createdAt });
    }
  }
  return out;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
