import { latestMarkets } from "@equitymesh/db";
import { getDb } from "../../../lib/db";
import { route } from "../../../lib/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Latest view per stock: reference price, pool price and deviation per venue, hook state, gap. */
export const GET = route(async () => ({ items: await latestMarkets(await getDb()) }));
