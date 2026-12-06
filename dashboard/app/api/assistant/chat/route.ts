import { createGuest, type User } from "@equitymesh/db";
import { z } from "zod";
import { assistantEnv } from "../../../../lib/server/assistant/config";
import { readBase } from "../../../../lib/server/assistant/bases";
import { assertCanTurn, runTurn, type TurnEvent, type TurnResult } from "../../../../lib/server/assistant/turn";
import { getDb } from "../../../../lib/server/db";
import { HttpError, route } from "../../../../lib/server/http";
import { actorFromRequest, assertSameOrigin, clientKey, GUEST_COOKIE, sessionCookie } from "../../../../lib/server/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ conversationId: z.string().uuid().optional(), message: z.string() });

/**
 * One chat turn (docs/AI_SPEC.md), streamed as server-sent events: "delta" (text as the model writes
 * it), "reset", "status" (a tool is running), then "done" with the stored result, or "error".
 * Refusals (limits) come before the stream, with their HTTP status. Nothing changes until /confirm.
 * Without a sign-in the visitor is a guest (questions only); the first accepted message creates one.
 */
export const POST = route(async (req) => {
  assertSameOrigin(req);
  const body = Body.parse(await req.json().catch(() => ({})));
  const db = await getDb();
  const client = clientKey(req);
  const actor = await actorFromRequest(req);
  // a new guest's limits depend only on its address, so they are checked before the row exists
  const probe: User = actor ?? { id: 0, name: "guest", role: "viewer", createdAt: new Date().toISOString(), guest: true };
  await assertCanTurn({ db, user: probe, env: assistantEnv(), client }, body);
  let user = actor;
  let setCookie: string | null = null;
  if (!user) {
    const g = await createGuest(db, client);
    user = g.user;
    setCookie = sessionCookie(req, g.token, g.expiresAt, GUEST_COOKIE);
  }
  const deps = { db, user, env: assistantEnv(), readBase: readBase(), client };

  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: TurnEvent | { type: "done"; result: TurnResult } | { type: "error"; status: number; message: string }) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch {
          // the browser went away: the turn still finishes and is stored, so a reload shows it
          open = false;
        }
      };
      try {
        send({ type: "done", result: await runTurn({ ...deps, onEvent: send }, body) });
      } catch (err) {
        if (err instanceof HttpError) send({ type: "error", status: err.status, message: err.message });
        else {
          console.error("[api] POST /api/assistant/chat:", err);
          send({ type: "error", status: 500, message: "internal error" });
        }
      } finally {
        if (open) controller.close();
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
      "x-accel-buffering": "no",
      ...(setCookie ? { "set-cookie": setCookie } : {}),
    },
  });
});
