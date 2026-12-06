import { createUser, openDb } from "@equitymesh/db";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { POST as chat } from "../app/api/assistant/chat/route";
import { POST as confirm } from "../app/api/assistant/confirm/route";
import { POST as login } from "../app/api/auth/login/route";
import { POST as logout } from "../app/api/auth/logout/route";
import { resetDbForTests } from "../lib/server/db";

const ORIGIN = "https://app.example";
const req = (url: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${ORIGIN}${url}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN, host: "app.example", "x-forwarded-proto": "https", "x-real-ip": "203.0.113.7", ...headers },
    body: JSON.stringify(body),
  });
const cookieOf = (r: Response) => r.headers.get("set-cookie") ?? "";

beforeAll(async () => {
  const url = pathToFileURL(path.join(mkdtempSync(path.join(os.tmpdir(), "em-auth-")), "web.db")).href;
  process.env.DATABASE_URL = url;
  resetDbForTests();
  const db = await openDb({ url });
  await createUser(db, "willi", "a long test password", "operator");
  await createUser(db, "ana", "a long test password", "viewer");
  db.close();
});

describe("sign-in and sessions", () => {
  it("signs in with a session cookie that scripts cannot read, Secure behind HTTPS", async () => {
    const r = await login(req("/api/auth/login", { name: "willi", password: "a long test password" }));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ user: { name: "willi", role: "operator" } });
    expect(cookieOf(r)).toMatch(/^em_session=[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=28800; Secure$/);
  });

  it("refuses posts from another site; without a session the chat is a guest's (here: off, no model key)", async () => {
    expect((await login(req("/api/auth/login", { name: "willi", password: "a long test password" }, { origin: "https://evil.example" }))).status).toBe(403);
    expect((await login(req("/api/auth/login", { name: "willi", password: "a long test password" }, { origin: "" }))).status).toBe(403);
    expect((await chat(req("/api/assistant/chat", { message: "hi" }, { origin: "https://evil.example" }))).status).toBe(403);
    const guest = await chat(req("/api/assistant/chat", { message: "hi" }));
    expect(guest.status).toBe(503);
    expect(cookieOf(guest)).toBe(""); // a refused message creates no guest
  });

  it("a guest cannot confirm a change", async () => {
    expect((await confirm(req("/api/assistant/confirm", { pendingId: "00000000-0000-4000-8000-000000000000" }))).status).toBe(401);
  });

  it("only an operator may confirm a change", async () => {
    const r = await login(req("/api/auth/login", { name: "ana", password: "a long test password" }, { "x-real-ip": "203.0.113.8" }));
    const cookie = cookieOf(r).split(";")[0]!;
    const res = await confirm(req("/api/assistant/confirm", { pendingId: "00000000-0000-4000-8000-000000000000" }, { cookie }));
    expect(res.status).toBe(403);
  });

  it("locks the name after five wrong passwords, and signs out", async () => {
    for (let i = 0; i < 5; i++) expect((await login(req("/api/auth/login", { name: "willi", password: "wrong password!!" }, { "x-real-ip": `198.51.100.${i}` }))).status).toBe(401);
    const locked = await login(req("/api/auth/login", { name: "willi", password: "a long test password" }, { "x-real-ip": "198.51.100.50" }));
    expect(locked.status).toBe(429);
    expect((await locked.json()).error).toMatch(/15 minutes/);
    const out = await logout(req("/api/auth/logout", {}));
    expect(cookieOf(out)).toMatch(/Max-Age=0/);
  });
});
