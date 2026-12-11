import { cyclesAfter } from "@equitymesh/db";
import { getDb } from "../../../lib/server/db";
import { route } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const POLL_MS = 2_000;
const PING_EVERY = 8; // keep-alive comment every ~16 s (proxies drop idle connections)

/**
 * Live stream (server-sent events): one `cycle` event per finished bot cycle, with the same
 * fields as /api/cycles items. ?since=<unix ms> replays cycles finished after that time
 * (the browser's EventSource reconnects with it via Last-Event-ID too).
 *
 *   const es = new EventSource("/app/api/events");   // withBase("/api/events")
 *   es.addEventListener("cycle", (e) => console.log(JSON.parse(e.data)));
 */
export const GET = route(async (req) => {
  const db = await getDb();
  const url = new URL(req.url);
  const resumeFrom = req.headers.get("last-event-id") ?? url.searchParams.get("since");
  let last = resumeFrom && /^\d+$/.test(resumeFrom) ? Number(resumeFrom) : Date.now();

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval> | undefined;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let ticks = 0;
      let busy = false;
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      const stop = () => {
        clearInterval(timer);
        try {
          controller.close();
        } catch {
          // already closed
        }
      };
      send(`retry: 3000\n\n`);
      timer = setInterval(async () => {
        if (busy) return;
        busy = true;
        try {
          for (const c of await cyclesAfter(db, last)) {
            last = Date.parse(c.finishedAt);
            send(`id: ${last}\nevent: cycle\ndata: ${JSON.stringify(c)}\n\n`);
          }
          if (++ticks % PING_EVERY === 0) send(`: ping\n\n`);
        } catch {
          stop(); // the client reconnects after `retry`
        } finally {
          busy = false;
        }
      }, POLL_MS);
      req.signal.addEventListener("abort", stop);
    },
    cancel() {
      clearInterval(timer);
    },
  });

  return new Response(stream, {
    headers: { "content-type": "text/event-stream", "cache-control": "no-cache, no-transform", connection: "keep-alive", "x-accel-buffering": "no" },
  });
});
