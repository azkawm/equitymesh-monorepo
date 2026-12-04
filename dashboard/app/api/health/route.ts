import { botStatus } from "@equitymesh/db";
import { getDb } from "../../../lib/server/db";
import { route } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Liveness for the dashboard and uptime checks: is the bot still producing cycles? */
export const GET = route(async () => {
  const s = await botStatus(await getDb());
  const staleSec = Number(process.env.BOT_STALE_SEC ?? 120);
  const last = s.lastCycle;
  const ageSec = last ? Math.max(0, Math.round((Date.now() - Date.parse(last.finishedAt)) / 1000)) : null;
  return {
    ok: true,
    bot: {
      alive: ageSec !== null && ageSec <= staleSec,
      lastCycleAt: last?.finishedAt ?? null,
      lastCycleAgeSec: ageSec,
      staleAfterSec: staleSec,
      breakerOpen: last?.breakerOpen ?? false,
    },
  };
});
