import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from "node:crypto";
import type { Db } from "./client";

/**
 * Accounts for the dashboard's chat assistant (docs/AI_SPEC.md): named users with a role, password
 * logins and server-side sessions. Created with IF NOT EXISTS like the control tables, so an older
 * build still opens the database after a rollback.
 *
 * Roles: "operator" may ask and change bot settings; "viewer" may only ask.
 */

export type Role = "operator" | "viewer";
export const ROLES: readonly Role[] = ["operator", "viewer"];

export const SESSION_TTL_MS = 8 * 3600_000;
/** failed logins allowed per username, and per client address, inside the window */
export const LOGIN_MAX_FAILURES = 5;
export const LOGIN_WINDOW_MS = 15 * 60_000;
export const MIN_PASSWORD_LENGTH = 12;

const TABLES = [
  `CREATE TABLE IF NOT EXISTS auth_users (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    name          TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    role          TEXT NOT NULL CHECK (role IN ('operator', 'viewer')),
    created_at    INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash TEXT PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_failures (
    id  INTEGER PRIMARY KEY AUTOINCREMENT,
    key TEXT NOT NULL,
    at  INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS auth_failures_key_at ON auth_failures (key, at)`,
];

const ready = new WeakSet<Db>();
export async function ensureAuthTables(db: Db): Promise<void> {
  if (ready.has(db)) return;
  await db.batch(TABLES, "write");
  ready.add(db);
}

export interface User {
  id: number;
  name: string;
  role: Role;
  createdAt: string;
  /** a visitor of the assistant who is not signed in (assistant.ts): negative id, viewer rights */
  guest?: true;
}

export class AuthError extends Error {}

const NAME = /^[a-z0-9][a-z0-9._-]{1,31}$/i;
const toUser = (r: Record<string, unknown>): User => ({
  id: Number(r.id),
  name: String(r.name),
  role: String(r.role) as Role,
  createdAt: new Date(Number(r.created_at)).toISOString(),
});

// ---------------------------------------------------------------------------------------------
// passwords: scrypt, stored as scrypt$N$r$p$salt$hash (base64)
// ---------------------------------------------------------------------------------------------

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
const scrypt = (password: string, salt: Buffer, o: ScryptOptions & { keylen: number }) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(password, salt, o.keylen, { N: o.N, r: o.r, p: o.p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key))));

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(password, Buffer.from(salt, "base64"), { N: Number(n), r: Number(r), p: Number(p), keylen: expected.length });
  return key.length === expected.length && timingSafeEqual(key, expected);
}

// a real hash to compare against when the user does not exist, so both paths take the same time
let dummyHash: Promise<string> | null = null;

// ---------------------------------------------------------------------------------------------
// users (managed with dashboard/scripts/users.ts on the server)
// ---------------------------------------------------------------------------------------------

export async function createUser(db: Db, name: string, password: string, role: Role, now = Date.now()): Promise<User> {
  await ensureAuthTables(db);
  if (!NAME.test(name)) throw new AuthError("name: 2 to 32 letters, digits, '.', '_' or '-'");
  if (!ROLES.includes(role)) throw new AuthError(`role must be ${ROLES.join(" or ")}`);
  if (password.length < MIN_PASSWORD_LENGTH) throw new AuthError(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  const existing = await db.execute({ sql: `SELECT 1 FROM auth_users WHERE name = ?`, args: [name] });
  if (existing.rows.length) throw new AuthError(`user ${name} already exists`);
  await db.execute({ sql: `INSERT INTO auth_users (name, password_hash, role, created_at) VALUES (?, ?, ?, ?)`, args: [name, await hashPassword(password), role, now] });
  return (await findUser(db, name))!;
}

export async function findUser(db: Db, name: string): Promise<User | null> {
  await ensureAuthTables(db);
  const rs = await db.execute({ sql: `SELECT id, name, role, created_at FROM auth_users WHERE name = ?`, args: [name] });
  return rs.rows.length ? toUser(rs.rows[0]!) : null;
}

export async function listUsers(db: Db): Promise<User[]> {
  await ensureAuthTables(db);
  const rs = await db.execute(`SELECT id, name, role, created_at FROM auth_users ORDER BY name`);
  return rs.rows.map(toUser);
}

export async function setRole(db: Db, name: string, role: Role): Promise<void> {
  if (!ROLES.includes(role)) throw new AuthError(`role must be ${ROLES.join(" or ")}`);
  const user = await mustFind(db, name);
  await db.execute({ sql: `UPDATE auth_users SET role = ? WHERE id = ?`, args: [role, user.id] });
}

/** New password; signs the user out everywhere. */
export async function setPassword(db: Db, name: string, password: string): Promise<void> {
  if (password.length < MIN_PASSWORD_LENGTH) throw new AuthError(`password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  const user = await mustFind(db, name);
  await db.batch(
    [
      { sql: `UPDATE auth_users SET password_hash = ? WHERE id = ?`, args: [await hashPassword(password), user.id] },
      { sql: `DELETE FROM auth_sessions WHERE user_id = ?`, args: [user.id] },
    ],
    "write",
  );
}

/** Deletes the account and its sessions (its chat history stays, for the audit trail). */
export async function removeUser(db: Db, name: string): Promise<void> {
  const user = await mustFind(db, name);
  await db.batch(
    [
      { sql: `DELETE FROM auth_sessions WHERE user_id = ?`, args: [user.id] },
      { sql: `DELETE FROM auth_users WHERE id = ?`, args: [user.id] },
    ],
    "write",
  );
}

async function mustFind(db: Db, name: string): Promise<User> {
  const user = await findUser(db, name);
  if (!user) throw new AuthError(`no user ${name}`);
  return user;
}

// ---------------------------------------------------------------------------------------------
// login, sessions, lockout
// ---------------------------------------------------------------------------------------------

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type LoginResult = { ok: true; user: User; token: string; expiresAt: number } | { ok: false; reason: "locked" | "invalid" };

/**
 * Checks a login. Locked when either the username or the client address has LOGIN_MAX_FAILURES
 * failures in the last LOGIN_WINDOW_MS (checked before the password, so a locked account cannot be
 * probed). On success returns a new session token; only its hash is stored.
 */
export async function login(db: Db, name: string, password: string, clientKey: string, now = Date.now()): Promise<LoginResult> {
  await ensureAuthTables(db);
  const keys = [`user:${name.toLowerCase()}`, `ip:${clientKey}`];
  const since = now - LOGIN_WINDOW_MS;
  for (const key of keys) {
    const rs = await db.execute({ sql: `SELECT COUNT(*) AS n FROM auth_failures WHERE key = ? AND at > ?`, args: [key, since] });
    if (Number(rs.rows[0]!.n) >= LOGIN_MAX_FAILURES) return { ok: false, reason: "locked" };
  }
  const rs = await db.execute({ sql: `SELECT id, name, role, created_at, password_hash FROM auth_users WHERE name = ?`, args: [name] });
  const row = rs.rows[0];
  dummyHash ??= hashPassword(randomBytes(16).toString("hex"));
  const ok = await verifyPassword(password, row ? String(row.password_hash) : await dummyHash);
  if (!row || !ok) {
    await db.batch(
      [...keys.map((key) => ({ sql: `INSERT INTO auth_failures (key, at) VALUES (?, ?)`, args: [key, now] })), { sql: `DELETE FROM auth_failures WHERE at < ?`, args: [now - 24 * 3600_000] }],
      "write",
    );
    return { ok: false, reason: "invalid" };
  }
  const token = randomBytes(32).toString("base64url");
  const expiresAt = now + SESSION_TTL_MS;
  await db.batch(
    [
      { sql: `INSERT INTO auth_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`, args: [sha256(token), Number(row.id), now, expiresAt] },
      { sql: `DELETE FROM auth_sessions WHERE expires_at < ?`, args: [now] },
    ],
    "write",
  );
  return { ok: true, user: toUser(row), token, expiresAt };
}

/** The user behind a session token, or null (unknown, expired, or the user was removed). */
export async function sessionUser(db: Db, token: string | null | undefined, now = Date.now()): Promise<User | null> {
  if (!token || token.length > 200) return null;
  await ensureAuthTables(db);
  const rs = await db.execute({
    sql: `SELECT u.id, u.name, u.role, u.created_at FROM auth_sessions s JOIN auth_users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?`,
    args: [sha256(token), now],
  });
  return rs.rows.length ? toUser(rs.rows[0]!) : null;
}

export async function logout(db: Db, token: string): Promise<void> {
  await ensureAuthTables(db);
  await db.execute({ sql: `DELETE FROM auth_sessions WHERE token_hash = ?`, args: [sha256(token)] });
}
