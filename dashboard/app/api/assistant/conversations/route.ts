import { listConversations } from "@equitymesh/db";
import { getDb } from "../../../../lib/server/db";
import { route } from "../../../../lib/server/http";
import { actorFromRequest } from "../../../../lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The signed-in user's (or this browser's guest's) conversations, newest first. */
export const GET = route(async (req) => {
  const user = await actorFromRequest(req);
  return { items: user ? await listConversations(await getDb(), user.id) : [] };
});
