import { latestMarkets } from "@equitymesh/db";
import { getDb } from "../../../lib/server/db";
import { route } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Latest view per stock: reference price, pool price and deviation per venue, hook state, gap. */
export const GET = route(async () => ({ items: await latestMarkets(await getDb()) }));
