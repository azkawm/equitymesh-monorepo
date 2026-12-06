import { applyControl, ControlError, controlLog, DEFAULT_PAUSE_TTL_SEC, lastApplied, MAX_MIN_GAP_BPS, MAX_MIN_NET_PROFIT, MAX_TTL_SEC, MIN_ACTIVE_CHAINS, readControl, type ControlCommand } from "@equitymesh/db";
import { timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { chainName } from "../../../lib/server/chains";
import { getDb } from "../../../lib/server/db";
import { HttpError, route, ticker } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Control API (docs/CONTROL_API.md): the few settings an operator, a script or a chat AI may change
 * while the bot runs. GET shows them (and what the bot applied last cycle). POST changes one, and
 * needs `Authorization: Bearer <CONTROL_TOKEN>`; without CONTROL_TOKEN in the environment POST is off.
 * The public nginx sites only pass GET, so POST works from the server itself only.
 */

const token = () => {
  const t = process.env.CONTROL_TOKEN?.trim();
  return t && t.length >= 24 ? t : null;
};

function authorize(req: Request): void {
  const expected = token();
  if (!expected) throw new HttpError(503, "control API is off: set CONTROL_TOKEN (24+ characters) in ops.env on the server");
  const given = /^Bearer (.+)$/.exec(req.headers.get("authorization") ?? "")?.[1] ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(401, "missing or wrong control token");
}

async function view() {
  const db = await getDb();
  const [settings, applied, log] = await Promise.all([readControl(db), lastApplied(db), controlLog(db, 20)]);
  return {
    writable: token() !== null,
    limits: { maxMinNetProfit: MAX_MIN_NET_PROFIT, maxMinGapBps: MAX_MIN_GAP_BPS, minActiveChains: MIN_ACTIVE_CHAINS, defaultPauseTtlSec: DEFAULT_PAUSE_TTL_SEC, maxTtlSec: MAX_TTL_SEC },
    settings,
    /** what the bot did with them in its latest cycle; null until a bot with control support has run */
    applied: applied ? { ...applied, chains: applied.scope.chainIds.map((id) => ({ chainId: id, name: chainName(id) })) } : null,
    log,
  };
}

export const GET = route(view);

const chainId = z.number().int().positive();
const ttlSec = z.number().int().optional();
const command = z.discriminatedUnion("action", [
  z.object({ action: z.literal("set_min_net_profit"), value: z.string(), ticker: ticker.optional(), ttlSec }),
  z.object({ action: z.literal("clear_min_net_profit"), ticker: ticker.optional() }),
  z.object({ action: z.literal("set_min_gap"), bps: z.number(), ticker: ticker.optional(), ttlSec }),
  z.object({ action: z.literal("clear_min_gap"), ticker: ticker.optional() }),
  z.object({ action: z.literal("pause_chain"), chainId, ttlSec }),
  z.object({ action: z.literal("resume_chain"), chainId }),
  z.object({ action: z.literal("focus_chains"), chainIds: z.array(chainId).min(1).max(16), ttlSec }),
  z.object({ action: z.literal("clear_focus") }),
  z.object({ action: z.literal("reset") }),
]);
const envelope = z.object({ actor: z.string().trim().min(1).max(80), reason: z.string().max(300).optional() });

export const POST = route(async (req) => {
  authorize(req);
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new HttpError(400, "body must be JSON");
  }
  const meta = envelope.parse(body);
  const cmd = command.parse(body) as ControlCommand;

  const db = await getDb();
  const applied = await lastApplied(db);
  if (!applied) throw new HttpError(503, "the bot has not reported what it trades yet; try again after its next cycle");
  try {
    await applyControl(db, cmd, applied.scope, meta);
  } catch (err) {
    if (err instanceof ControlError) throw new HttpError(422, err.message);
    throw err;
  }
  return { ok: true, note: "the bot applies this at the start of its next cycle (within ~15 s)", ...(await view()) };
});
