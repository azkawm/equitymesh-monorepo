import { getConversation } from "@equitymesh/db";
import { transcript } from "../../../../../lib/server/assistant/transcript";
import { getDb } from "../../../../../lib/server/db";
import { HttpError, route } from "../../../../../lib/server/http";
import { actorFromRequest } from "../../../../../lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** One of the user's own conversations, as the chat shows it. */
export const GET = route(async (req, { params }: { params: Promise<{ id: string }> }) => {
  const user = await actorFromRequest(req);
  if (!user) throw new HttpError(404, "conversation not found");
  const { id } = await params;
  const db = await getDb();
  const conversation = await getConversation(db, user.id, id);
  if (!conversation) throw new HttpError(404, "conversation not found");
  return { conversation, items: await transcript(db, id) };
});
