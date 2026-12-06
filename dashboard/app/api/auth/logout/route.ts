import { logout } from "@equitymesh/db";
import { getDb } from "../../../../lib/server/db";
import { json, route } from "../../../../lib/server/http";
import { assertSameOrigin, clearedCookie, readCookie, SESSION_COOKIE } from "../../../../lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const token = readCookie(req, SESSION_COOKIE);
  if (token) await logout(await getDb(), token);
  const res = json({ ok: true });
  res.headers.append("set-cookie", clearedCookie(req));
  return res;
});
