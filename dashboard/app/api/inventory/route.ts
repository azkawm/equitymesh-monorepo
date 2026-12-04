import { latestInventory, latestMarkets } from "@equitymesh/db";
import { getDb } from "../../../lib/server/db";
import { route } from "../../../lib/server/http";
import { valueInventory } from "../../../lib/server/value";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Bot balances per chain from the latest cycle, valued in USD (mUSDT raw units, 6 decimals). */
export const GET = route(async () => {
  const db = await getDb();
  const [inv, markets] = await Promise.all([latestInventory(db), latestMarkets(db)]);
  return inv ? valueInventory(inv, markets) : null;
});
