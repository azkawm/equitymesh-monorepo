import { guestUser, sessionUser, type Role, type User } from "@equitymesh/db";
import { getDb } from "./db";
import { HttpError } from "./http";

// Login sessions for the assistant (docs/AI_SPEC.md). The cookie holds a random token; the database
// keeps only its hash. HttpOnly + SameSite=Strict, Secure behind HTTPS, and every POST must come
// from this site (Origin check) as a second guard against cross-site requests.

export const SESSION_COOKIE = "em_session";
/** a visitor who asks without signing in (questions only) */
export const GUEST_COOKIE = "em_guest";

export function readCookie(req: Request, name: string): string | null {
  for (const part of (req.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

const isHttps = (req: Request) => req.headers.get("x-forwarded-proto") === "https" || new URL(req.url).protocol === "https:";

export function sessionCookie(req: Request, token: string, expiresAt: number, name = SESSION_COOKIE): string {
  const maxAge = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
  return `${name}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${isHttps(req) ? "; Secure" : ""}`;
}

export function clearedCookie(req: Request): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0${isHttps(req) ? "; Secure" : ""}`;
}

/** The address nginx saw (X-Real-IP), for login throttling; "local" when there is no proxy. */
export const clientKey = (req: Request) => req.headers.get("x-real-ip")?.trim() || "local";

/** POSTs must come from a page of this site: Origin's host equals the host the request was sent to. */
export function assertSameOrigin(req: Request): void {
  const origin = req.headers.get("origin");
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  if (!origin || !host) throw new HttpError(403, "request must come from the dashboard");
  let originHost = "";
  try {
    originHost = new URL(origin).host;
  } catch {
    // fall through: rejected below
  }
  if (originHost !== host) throw new HttpError(403, "request must come from the dashboard");
}

export async function userFromRequest(req: Request): Promise<User | null> {
  return sessionUser(await getDb(), readCookie(req, SESSION_COOKIE));
}

/** The signed-in user, else the guest of this browser, else null (a guest is created on the first message). */
export async function actorFromRequest(req: Request): Promise<User | null> {
  return (await userFromRequest(req)) ?? guestUser(await getDb(), readCookie(req, GUEST_COOKIE));
}

/** The signed-in user, or 401; with `role`, also 403 unless the user has it. */
export async function requireUser(req: Request, role?: Role): Promise<User> {
  const user = await userFromRequest(req);
  if (!user) throw new HttpError(401, "sign in to use the assistant");
  if (role && user.role !== role) throw new HttpError(403, `this needs the ${role} role`);
  return user;
}
