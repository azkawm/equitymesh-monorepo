import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { User } from "./auth";
import type { Db } from "./client";

/**
 * Storage for the dashboard's chat assistant (docs/AI_SPEC.md): conversations, the messages the model
 * sees, the setting changes it proposed (which run only after the user confirms them), and what each
 * model call cost. IF NOT EXISTS like the control tables, so a rollback still opens the database.
 */

const TABLES = [
  `CREATE TABLE IF NOT EXISTS assistant_conversations (
    id         TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    title      TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS assistant_conversations_user ON assistant_conversations (user_id, updated_at)`,
  `CREATE TABLE IF NOT EXISTS assistant_messages (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL,
    user_id         INTEGER NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('chat', 'event')),
    role            TEXT NOT NULL,
    body            TEXT NOT NULL,
    created_at      INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS assistant_messages_conv ON assistant_messages (conversation_id, id)`,
  `CREATE INDEX IF NOT EXISTS assistant_messages_user_at ON assistant_messages (user_id, role, created_at)`,
  `CREATE TABLE IF NOT EXISTS assistant_pending (
    id              TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL,
    user_id         INTEGER NOT NULL,
    commands        TEXT NOT NULL,
    reason          TEXT,
    confirms_needed INTEGER NOT NULL,
    confirms        INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL CHECK (status IN ('pending', 'done', 'cancelled', 'expired', 'failed')),
    created_at      INTEGER NOT NULL,
    expires_at      INTEGER NOT NULL,
    done_at         INTEGER,
    result          TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS assistant_pending_user_done ON assistant_pending (user_id, done_at)`,
  `CREATE TABLE IF NOT EXISTS assistant_usage (
    id                INTEGER PRIMARY KEY AUTOINCREMENT,
    at                INTEGER NOT NULL,
    user_id           INTEGER NOT NULL,
    model             TEXT NOT NULL,
    prompt_tokens     INTEGER NOT NULL,
    completion_tokens INTEGER NOT NULL,
    cost_usd          REAL NOT NULL,
    cost_estimated    INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS assistant_usage_at ON assistant_usage (at)`,
  // visitors who ask without signing in; their conversations and usage use user_id = -id
  `CREATE TABLE IF NOT EXISTS assistant_guests (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    token_hash TEXT NOT NULL UNIQUE,
    client     TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS assistant_guests_client ON assistant_guests (client)`,
];

const ready = new WeakSet<Db>();
export async function ensureAssistantTables(db: Db): Promise<void> {
  if (ready.has(db)) return;
  await db.batch(TABLES, "write");
  ready.add(db);
}

// ---------------------------------------------------------------------------------------------
// conversations and messages
// ---------------------------------------------------------------------------------------------

export interface Conversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

/** kind "chat": part of what the model sees (OpenAI message JSON); "event": shown to the user only. */
export interface StoredMessage {
  id: number;
  kind: "chat" | "event";
  role: string;
  body: unknown;
  createdAt: string;
}

const iso = (ms: unknown) => new Date(Number(ms)).toISOString();

export async function createConversation(db: Db, userId: number, title: string, now = Date.now()): Promise<Conversation> {
  await ensureAssistantTables(db);
  const id = randomUUID();
  const t = title.replace(/\s+/g, " ").trim().slice(0, 80) || "New conversation";
  await db.execute({ sql: `INSERT INTO assistant_conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`, args: [id, userId, t, now, now] });
  return { id, title: t, createdAt: iso(now), updatedAt: iso(now) };
}

/** Only the owner's conversations; null when it is someone else's or does not exist. */
export async function getConversation(db: Db, userId: number, id: string): Promise<Conversation | null> {
  await ensureAssistantTables(db);
  const rs = await db.execute({ sql: `SELECT id, title, created_at, updated_at FROM assistant_conversations WHERE id = ? AND user_id = ?`, args: [id, userId] });
  const r = rs.rows[0];
  return r ? { id: String(r.id), title: String(r.title), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) } : null;
}

export async function listConversations(db: Db, userId: number, limit = 50): Promise<Conversation[]> {
  await ensureAssistantTables(db);
  const rs = await db.execute({ sql: `SELECT id, title, created_at, updated_at FROM assistant_conversations WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?`, args: [userId, limit] });
  return rs.rows.map((r) => ({ id: String(r.id), title: String(r.title), createdAt: iso(r.created_at), updatedAt: iso(r.updated_at) }));
}

export async function addMessages(db: Db, conversationId: string, userId: number, messages: { kind: "chat" | "event"; role: string; body: unknown }[], now = Date.now()): Promise<void> {
  if (messages.length === 0) return;
  await ensureAssistantTables(db);
  await db.batch(
    [
      ...messages.map((m) => ({
        sql: `INSERT INTO assistant_messages (conversation_id, user_id, kind, role, body, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        args: [conversationId, userId, m.kind, m.role, JSON.stringify(m.body), now],
      })),
      { sql: `UPDATE assistant_conversations SET updated_at = ? WHERE id = ?`, args: [now, conversationId] },
    ],
    "write",
  );
}

export async function listMessages(db: Db, conversationId: string, opts: { kind?: "chat" | "event"; lastN?: number } = {}): Promise<StoredMessage[]> {
  await ensureAssistantTables(db);
  const where = [`conversation_id = ?`];
  const args: (string | number)[] = [conversationId];
  if (opts.kind) where.push(`kind = ?`), args.push(opts.kind);
  const sql = opts.lastN
    ? `SELECT * FROM (SELECT * FROM assistant_messages WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT ?) ORDER BY id`
    : `SELECT * FROM assistant_messages WHERE ${where.join(" AND ")} ORDER BY id`;
  if (opts.lastN) args.push(opts.lastN);
  const rs = await db.execute({ sql, args });
  return rs.rows.map((r) => ({ id: Number(r.id), kind: String(r.kind) as "chat" | "event", role: String(r.role), body: JSON.parse(String(r.body)), createdAt: iso(r.created_at) }));
}

/** Messages the user sent since `since` (for the per-user hourly limit). */
export async function userMessagesSince(db: Db, userId: number, since: number): Promise<number> {
  await ensureAssistantTables(db);
  const rs = await db.execute({ sql: `SELECT COUNT(*) AS n FROM assistant_messages WHERE user_id = ? AND kind = 'chat' AND role = 'user' AND created_at > ?`, args: [userId, since] });
  return Number(rs.rows[0]!.n);
}

// ---------------------------------------------------------------------------------------------
// pending changes: proposed by the model, executed only by the user's confirmation
// ---------------------------------------------------------------------------------------------

export type PendingStatus = "pending" | "done" | "cancelled" | "expired" | "failed";

export interface PendingChange<C = unknown> {
  id: string;
  conversationId: string;
  userId: number;
  commands: C[];
  reason: string | null;
  confirmsNeeded: number;
  confirms: number;
  status: PendingStatus;
  createdAt: string;
  expiresAt: string;
  doneAt: string | null;
  result: unknown;
}

const toPending = (r: Record<string, unknown>): PendingChange => ({
  id: String(r.id),
  conversationId: String(r.conversation_id),
  userId: Number(r.user_id),
  commands: JSON.parse(String(r.commands)) as unknown[],
  reason: r.reason === null ? null : String(r.reason),
  confirmsNeeded: Number(r.confirms_needed),
  confirms: Number(r.confirms),
  status: String(r.status) as PendingStatus,
  createdAt: iso(r.created_at),
  expiresAt: iso(r.expires_at),
  doneAt: r.done_at === null ? null : iso(r.done_at),
  result: r.result === null ? null : JSON.parse(String(r.result)),
});

export async function createPending(
  db: Db,
  p: { conversationId: string; userId: number; commands: unknown[]; reason: string | null; confirmsNeeded: number; ttlMs: number },
  now = Date.now(),
): Promise<PendingChange> {
  await ensureAssistantTables(db);
  const id = randomUUID();
  // a newer proposal in the same conversation replaces any older one still waiting
  await db.batch(
    [
      { sql: `UPDATE assistant_pending SET status = 'expired', done_at = ? WHERE conversation_id = ? AND status = 'pending'`, args: [now, p.conversationId] },
      {
        sql: `INSERT INTO assistant_pending (id, conversation_id, user_id, commands, reason, confirms_needed, confirms, status, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'pending', ?, ?)`,
        args: [id, p.conversationId, p.userId, JSON.stringify(p.commands), p.reason, p.confirmsNeeded, now, now + p.ttlMs],
      },
    ],
    "write",
  );
  return (await getPending(db, id))!;
}

export async function getPending(db: Db, id: string): Promise<PendingChange | null> {
  await ensureAssistantTables(db);
  const rs = await db.execute({ sql: `SELECT * FROM assistant_pending WHERE id = ?`, args: [id] });
  return rs.rows.length ? toPending(rs.rows[0]!) : null;
}

export async function listPending(db: Db, conversationId: string): Promise<PendingChange[]> {
  await ensureAssistantTables(db);
  const rs = await db.execute({ sql: `SELECT * FROM assistant_pending WHERE conversation_id = ? ORDER BY created_at`, args: [conversationId] });
  return rs.rows.map(toPending);
}

/** Counts one confirmation; returns the updated row. Only a 'pending' row changes. */
export async function addConfirmation(db: Db, id: string): Promise<PendingChange | null> {
  await ensureAssistantTables(db);
  await db.execute({ sql: `UPDATE assistant_pending SET confirms = confirms + 1 WHERE id = ? AND status = 'pending'`, args: [id] });
  return getPending(db, id);
}

/**
 * Moves a pending row to a final status. Returns false if it was no longer pending (a double click,
 * or a second tab), so a change can only ever run once.
 */
export async function finishPending(db: Db, id: string, status: Exclude<PendingStatus, "pending">, result: unknown, now = Date.now()): Promise<boolean> {
  await ensureAssistantTables(db);
  const rs = await db.execute({
    sql: `UPDATE assistant_pending SET status = ?, done_at = ?, result = ? WHERE id = ? AND status = 'pending'`,
    args: [status, now, result === undefined ? null : JSON.stringify(result), id],
  });
  return rs.rowsAffected === 1;
}

/** Records the outcome on a change already claimed with finishPending (the status may move done -> failed). */
export async function setPendingResult(db: Db, id: string, status: "done" | "failed", result: unknown): Promise<void> {
  await ensureAssistantTables(db);
  await db.execute({ sql: `UPDATE assistant_pending SET status = ?, result = ? WHERE id = ? AND status IN ('done', 'failed')`, args: [status, JSON.stringify(result), id] });
}

/** Setting changes a user carried out since `since` (each command counts as one). */
export async function userChangesSince(db: Db, userId: number, since: number): Promise<number> {
  await ensureAssistantTables(db);
  const rs = await db.execute({ sql: `SELECT commands, result FROM assistant_pending WHERE user_id = ? AND status IN ('done', 'failed') AND done_at > ?`, args: [userId, since] });
  let n = 0;
  for (const r of rs.rows) {
    // a failed batch only counts the commands that were actually sent
    const sent = r.result === null ? null : (JSON.parse(String(r.result)) as { sent?: number }).sent;
    n += typeof sent === "number" ? sent : (JSON.parse(String(r.commands)) as unknown[]).length;
  }
  return n;
}

// ---------------------------------------------------------------------------------------------
// usage: what model calls cost (for the daily cap)
// ---------------------------------------------------------------------------------------------

export async function recordUsage(
  db: Db,
  u: { userId: number; model: string; promptTokens: number; completionTokens: number; costUsd: number; estimated: boolean },
  now = Date.now(),
): Promise<void> {
  await ensureAssistantTables(db);
  await db.execute({
    sql: `INSERT INTO assistant_usage (at, user_id, model, prompt_tokens, completion_tokens, cost_usd, cost_estimated) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    args: [now, u.userId, u.model, u.promptTokens, u.completionTokens, u.costUsd, u.estimated ? 1 : 0],
  });
}

/** Total model cost since `since` (USD), across all users; `guestsOnly` counts only guests. */
export async function costSince(db: Db, since: number, guestsOnly = false): Promise<number> {
  await ensureAssistantTables(db);
  const rs = await db.execute({ sql: `SELECT COALESCE(SUM(cost_usd), 0) AS c FROM assistant_usage WHERE at >= ?${guestsOnly ? " AND user_id < 0" : ""}`, args: [since] });
  return Number(rs.rows[0]!.c);
}

// ---------------------------------------------------------------------------------------------
// guests: ask without signing in (read tools only), known by a cookie, forgotten after GUEST_TTL_MS
// ---------------------------------------------------------------------------------------------

export const GUEST_TTL_MS = 3 * 86_400_000;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const asGuest = (id: number, createdAt: unknown): User => ({ id: -id, name: "guest", role: "viewer", createdAt: iso(createdAt), guest: true });

/** A new guest for this address; also deletes expired guests with their conversations. */
export async function createGuest(db: Db, client: string, now = Date.now()): Promise<{ user: User; token: string; expiresAt: number }> {
  await ensureAssistantTables(db);
  await purgeGuests(db, now);
  const token = randomBytes(32).toString("base64url");
  const expiresAt = now + GUEST_TTL_MS;
  const rs = await db.execute({
    sql: `INSERT INTO assistant_guests (token_hash, client, created_at, expires_at) VALUES (?, ?, ?, ?)`,
    args: [sha256(token), client, now, expiresAt],
  });
  return { user: asGuest(Number(rs.lastInsertRowid), now), token, expiresAt };
}

export async function guestUser(db: Db, token: string | null | undefined, now = Date.now()): Promise<User | null> {
  if (!token) return null;
  await ensureAssistantTables(db);
  const rs = await db.execute({ sql: `SELECT id, created_at FROM assistant_guests WHERE token_hash = ? AND expires_at > ?`, args: [sha256(token), now] });
  const r = rs.rows[0];
  return r ? asGuest(Number(r.id), r.created_at) : null;
}

/** Messages sent by guests from this address since `since` (the per-address hourly limit). */
export async function guestMessagesSince(db: Db, client: string, since: number): Promise<number> {
  await ensureAssistantTables(db);
  const rs = await db.execute({
    sql: `SELECT COUNT(*) AS n FROM assistant_messages m JOIN assistant_guests g ON m.user_id = -g.id
          WHERE g.client = ? AND m.kind = 'chat' AND m.role = 'user' AND m.created_at > ?`,
    args: [client, since],
  });
  return Number(rs.rows[0]!.n);
}

async function purgeGuests(db: Db, now: number): Promise<void> {
  const gone = `SELECT -id FROM assistant_guests WHERE expires_at <= ?`;
  await db.batch(
    [
      { sql: `DELETE FROM assistant_messages WHERE user_id IN (${gone})`, args: [now] },
      { sql: `DELETE FROM assistant_conversations WHERE user_id IN (${gone})`, args: [now] },
      { sql: `DELETE FROM assistant_guests WHERE expires_at <= ?`, args: [now] },
    ],
    "write",
  );
}
