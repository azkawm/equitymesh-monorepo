import { z } from "zod";
import { assistantEnv } from "../../../../lib/server/assistant/config";
import { controlBase } from "../../../../lib/server/assistant/bases";
import { confirmPending } from "../../../../lib/server/assistant/confirm";
import { getDb } from "../../../../lib/server/db";
import { route } from "../../../../lib/server/http";
import { assertSameOrigin, requireUser } from "../../../../lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ pendingId: z.string().uuid() });

/** The user's click on Confirm: runs the proposed change (a reset or several changes need two clicks). */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const user = await requireUser(req, "operator");
  const { pendingId } = Body.parse(await req.json().catch(() => ({})));
  return confirmPending({ db: await getDb(), user, env: assistantEnv(), controlBase: controlBase() }, pendingId);
});
