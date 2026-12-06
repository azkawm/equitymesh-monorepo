import { beforeEach, describe, expect, it } from "vitest";
import {
  addConfirmation,
  addMessages,
  AuthError,
  costSince,
  createConversation,
  createPending,
  createUser,
  finishPending,
  getConversation,
  getPending,
  hashPassword,
  listMessages,
  listUsers,
  login,
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  logout,
  openDb,
  recordUsage,
  removeUser,
  schemaVersion,
  SCHEMA_VERSION,
  sessionUser,
  SESSION_TTL_MS,
  setPassword,
  setRole,
  userChangesSince,
  userMessagesSince,
  verifyPassword,
  type Db,
} from "../src";

const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const PW = "correct horse battery";

let db: Db;
beforeEach(async () => {
  db = await openDb({ url: ":memory:" });
});

describe("auth", () => {
  it("hashes passwords with a salt and verifies them", async () => {
    const a = await hashPassword(PW);
    expect(a).toMatch(/^scrypt\$16384\$8\$1\$/);
    expect(a).not.toBe(await hashPassword(PW));
    expect(await verifyPassword(PW, a)).toBe(true);
    expect(await verifyPassword("wrong password!", a)).toBe(false);
    expect(await verifyPassword(PW, "garbage")).toBe(false);
  });

  it("creates named users with a role, and validates name, role and password", async () => {
    await createUser(db, "willi", PW, "operator", T0);
    await createUser(db, "ana", PW, "viewer", T0);
    expect((await listUsers(db)).map((u) => [u.name, u.role])).toEqual([["ana", "viewer"], ["willi", "operator"]]);
    await expect(createUser(db, "WILLI", PW, "viewer")).rejects.toThrow(/already exists/); // names are case-insensitive
    await expect(createUser(db, "x", PW, "viewer")).rejects.toThrow(/name/);
    await expect(createUser(db, "bob", "short", "viewer")).rejects.toThrow(/at least 12/);
    await expect(createUser(db, "bob", PW, "admin" as never)).rejects.toBeInstanceOf(AuthError);
    expect(await schemaVersion(db)).toBe(SCHEMA_VERSION); // no migration bump: a rollback still opens the database
  });

  it("logs in, keeps the session 8 hours, and logs out", async () => {
    await createUser(db, "willi", PW, "operator", T0);
    const ok = await login(db, "Willi", PW, "1.2.3.4", T0);
    if (!ok.ok) throw new Error("login failed");
    expect(ok.expiresAt).toBe(T0 + SESSION_TTL_MS);
    expect((await sessionUser(db, ok.token, T0 + 1000))?.name).toBe("willi");
    expect(await sessionUser(db, ok.token, T0 + SESSION_TTL_MS + 1)).toBeNull();
    expect(await sessionUser(db, "not-a-token", T0)).toBeNull();
    await logout(db, ok.token);
    expect(await sessionUser(db, ok.token, T0 + 1000)).toBeNull();
  });

  it("locks a name after repeated failures, even with the right password, until the window passes", async () => {
    await createUser(db, "willi", PW, "operator", T0);
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) expect(await login(db, "willi", "wrong password!", `10.0.0.${i}`, T0)).toEqual({ ok: false, reason: "invalid" });
    expect(await login(db, "willi", PW, "10.0.0.99", T0 + 1000)).toEqual({ ok: false, reason: "locked" });
    expect((await login(db, "willi", PW, "10.0.0.99", T0 + LOGIN_WINDOW_MS + 1)).ok).toBe(true);
  });

  it("locks a client address that guesses across many names", async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) await login(db, `nobody${i}`, "whatever-password", "6.6.6.6", T0);
    await createUser(db, "willi", PW, "operator", T0);
    expect(await login(db, "willi", PW, "6.6.6.6", T0 + 1000)).toEqual({ ok: false, reason: "locked" });
    expect((await login(db, "willi", PW, "7.7.7.7", T0 + 1000)).ok).toBe(true);
  });

  it("a new password or a removed account ends the user's sessions", async () => {
    await createUser(db, "willi", PW, "operator", T0);
    const s1 = await login(db, "willi", PW, "ip", T0);
    if (!s1.ok) throw new Error("login failed");
    await setPassword(db, "willi", "another long password");
    expect(await sessionUser(db, s1.token, T0 + 1)).toBeNull();
    await setRole(db, "willi", "viewer");
    const s2 = await login(db, "willi", "another long password", "ip", T0);
    if (!s2.ok) throw new Error("login failed");
    expect((await sessionUser(db, s2.token, T0 + 1))?.role).toBe("viewer");
    await removeUser(db, "willi");
    expect(await sessionUser(db, s2.token, T0 + 1)).toBeNull();
  });
});

describe("assistant storage", () => {
  it("keeps each user's conversations to themselves", async () => {
    const c = await createConversation(db, 1, "  how much did we   make today?  ", T0);
    expect(c.title).toBe("how much did we make today?");
    expect(await getConversation(db, 1, c.id)).toMatchObject({ id: c.id });
    expect(await getConversation(db, 2, c.id)).toBeNull();
  });

  it("stores chat (model-visible) and events separately, in order, and counts a user's messages", async () => {
    const c = await createConversation(db, 1, "t", T0);
    await addMessages(db, c.id, 1, [
      { kind: "chat", role: "user", body: { role: "user", content: "hi" } },
      { kind: "event", role: "assistant", body: { type: "pending", id: "p1" } },
      { kind: "chat", role: "assistant", body: { role: "assistant", content: "hello" } },
    ], T0);
    expect((await listMessages(db, c.id, { kind: "chat" })).map((m) => m.role)).toEqual(["user", "assistant"]);
    expect((await listMessages(db, c.id)).map((m) => m.kind)).toEqual(["chat", "event", "chat"]);
    expect((await listMessages(db, c.id, { lastN: 1 }))[0]!.body).toEqual({ role: "assistant", content: "hello" });
    expect(await userMessagesSince(db, 1, T0 - 1)).toBe(1);
    expect(await userMessagesSince(db, 1, T0)).toBe(0);
  });

  it("runs a pending change at most once, and counts carried-out changes", async () => {
    const c = await createConversation(db, 1, "t", T0);
    const p = await createPending(db, { conversationId: c.id, userId: 1, commands: [{ action: "a" }, { action: "b" }], reason: "test", confirmsNeeded: 2, ttlMs: 600_000 }, T0);
    expect((await addConfirmation(db, p.id))?.confirms).toBe(1);
    expect(await finishPending(db, p.id, "done", { sent: 2 }, T0 + 1)).toBe(true);
    expect(await finishPending(db, p.id, "done", { sent: 2 }, T0 + 2)).toBe(false); // second click / second tab
    expect((await getPending(db, p.id))?.status).toBe("done");
    expect(await userChangesSince(db, 1, T0)).toBe(2);

    const failed = await createPending(db, { conversationId: c.id, userId: 1, commands: [{ action: "x" }, { action: "y" }], reason: null, confirmsNeeded: 1, ttlMs: 600_000 }, T0);
    await finishPending(db, failed.id, "failed", { sent: 1 }, T0 + 3);
    expect(await userChangesSince(db, 1, T0)).toBe(3); // only the command that was actually sent counts
  });

  it("a newer proposal replaces one still waiting in the same conversation", async () => {
    const c = await createConversation(db, 1, "t", T0);
    const old = await createPending(db, { conversationId: c.id, userId: 1, commands: [{}], reason: null, confirmsNeeded: 1, ttlMs: 600_000 }, T0);
    await createPending(db, { conversationId: c.id, userId: 1, commands: [{}], reason: null, confirmsNeeded: 1, ttlMs: 600_000 }, T0 + 1);
    expect((await getPending(db, old.id))?.status).toBe("expired");
    expect(await finishPending(db, old.id, "done", null)).toBe(false);
  });

  it("sums model cost across users from a given time", async () => {
    await recordUsage(db, { userId: 1, model: "m", promptTokens: 10, completionTokens: 5, costUsd: 0.0002, estimated: false }, T0);
    await recordUsage(db, { userId: 2, model: "m", promptTokens: 10, completionTokens: 5, costUsd: 0.0003, estimated: true }, T0 + 10);
    expect(await costSince(db, T0)).toBeCloseTo(0.0005, 10);
    expect(await costSince(db, T0 + 5)).toBeCloseTo(0.0003, 10);
  });
});
