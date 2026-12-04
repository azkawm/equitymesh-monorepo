import { listCycles } from "@equitymesh/db";
import { z } from "zod";
import { getDb } from "../../../lib/server/db";
import { limit, mode, query, route, ticker, time } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Query = z.object({
  ticker: ticker.optional(),
  outcome: z.enum(["EXECUTED", "PARTIAL", "FAILED", "NO_ACTION", "SIMULATED", "SKIPPED", "HALTED", "TIMEOUT"]).optional(),
  mode: mode.optional(),
  before: time.optional(),
  limit: limit.default(50),
});

/** Cycle list, newest first. Next page: ?before=<nextBefore>. */
export const GET = route(async (req) => listCycles(await getDb(), query(req, Query)));
