import { login } from "@equitymesh/db";
import { z } from "zod";
import { getDb } from "../../../../lib/server/db";
import { HttpError, json, route } from "../../../../lib/server/http";
import { assertSameOrigin, clientKey, sessionCookie } from "../../../../lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ name: z.string().trim().min(1).max(64), password: z.string().min(1).max(200) });

/** Signs a user in (accounts: dashboard/scripts/users.ts). Repeated failures lock the name and the address for 15 minutes. */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const body = Body.parse(await req.json().catch(() => ({})));
  const r = await login(await getDb(), body.name, body.password, clientKey(req));
  if (!r.ok) throw new HttpError(r.reason === "locked" ? 429 : 401, r.reason === "locked" ? "too many failed sign-ins; try again in 15 minutes" : "wrong name or password");
  const res = json({ user: { name: r.user.name, role: r.user.role } });
  res.headers.append("set-cookie", sessionCookie(req, r.token, r.expiresAt));
  return res;
});
