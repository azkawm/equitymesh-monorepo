import { botStatus, latestMarkets } from "@equitymesh/db";
import { chainName } from "../../../lib/server/chains";
import { getDb } from "../../../lib/server/db";
import { route } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** What the bot is doing: mode, stocks and venues it trades, US session, breaker, last outcome. */
export const GET = route(async () => {
  const db = await getDb();
  const [s, markets] = await Promise.all([botStatus(db), latestMarkets(db)]);
  const last = s.lastCycle;
  const chainIds = [...new Set(markets.flatMap((m) => m.view.venues.map((v) => v.chainId)))].sort((a, b) => a - b);
  return {
    mode: last?.mode ?? null,
    strategy: last?.strategy ?? null,
    session: last?.session ?? null,
    breakerOpen: last?.breakerOpen ?? false,
    lastCycle: last,
    cycleCount: s.cycleCount,
    firstCycleAt: s.firstCycleAt,
    stocks: markets.map((m) => ({ ticker: m.ticker, stockSymbol: m.view.stockSymbol, chainIds: m.view.venues.map((v) => v.chainId) })),
    chains: chainIds.map((id) => ({ chainId: id, name: chainName(id) })),
    priceSource: markets[0]?.view.reference ? { source: markets[0].view.reference.source, provider: markets[0].view.reference.provider ?? null } : null,
  };
});
