import { z } from "zod";
import { cancelPending } from "../../../../lib/server/assistant/confirm";
import { getDb } from "../../../../lib/server/db";
import { route } from "../../../../lib/server/http";
import { assertSameOrigin, requireUser } from "../../../../lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ pendingId: z.string().uuid() });

export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireUser(req);
  const { pendingId } = Body.parse(await req.json().catch(() => ({})));
  await cancelPending({ db: await getDb(), user }, pendingId);
  return { ok: true };
});
