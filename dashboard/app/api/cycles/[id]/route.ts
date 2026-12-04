import { getCycle } from "@equitymesh/db";
import { getDb } from "../../../../lib/server/db";
import { HttpError, route } from "../../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The full cycle record (docs/BOT_SPEC.md section 2), exactly as in cycles.jsonl. */
export const GET = route(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const { id } = await ctx.params;
  if (!/^[0-9a-zA-Z-]{1,64}$/.test(id)) throw new HttpError(400, "invalid cycle id");
  const record = await getCycle(await getDb(), id);
  if (!record) throw new HttpError(404, "cycle not found");
  return record;
});
