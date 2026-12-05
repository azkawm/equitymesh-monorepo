// What an operator has to act on now, derived from the API responses. Pure, so it is testable
// without a server. Each item exists only because a field in the data says so.
import type { CycleSummary, Health, IndexerStatus, MarketLatest, OracleLatest, Status } from "./api/types";
import { ago, ageSec, timeUtc } from "./format";
import { chainName } from "./server/chains";

export type Attention = { level: "danger" | "warning"; title: string; detail: string; cycleId: string | null };

export function needsAttention(i: {
  health: Health | null;
  status: Status | null;
  indexer: IndexerStatus | null;
  markets: MarketLatest[] | null;
  /** newest on-chain price-feed update per chain and stock */
  oracles?: OracleLatest | null;
  /** newest PARTIAL cycle, if any */
  partial: CycleSummary | null;
  now?: number;
}): Attention[] {
  const now = i.now ?? Date.now();
  const items: Attention[] = [];

  if (i.health && !i.health.bot.alive) {
    items.push({
      level: "danger",
      title: i.health.bot.lastCycleAt ? "The bot has stopped producing cycles" : "The bot has not logged a cycle yet",
      detail: i.health.bot.lastCycleAt
        ? `Last cycle ${ago(i.health.bot.lastCycleAgeSec)}; it should finish one every 15 s (stale after ${i.health.bot.staleAfterSec} s). Check the bot service.`
        : "Start the bot; cycles appear here as it logs them.",
      cycleId: null,
    });
  }

  if (i.status?.breakerOpen) {
    items.push({
      level: "danger",
      title: "Circuit breaker open",
      detail: "New trades are paused; the bot keeps monitoring. Resume is manual (npm start -- --resume) after checking the cause.",
      cycleId: i.partial?.cycleId ?? i.status.lastCycle?.cycleId ?? null,
    });
  }

  // a PARTIAL in the last 24h left a one-sided position (docs/BOT_SPEC.md §3.2)
  if (i.partial && now - Date.parse(i.partial.startedAt) <= 86_400_000) {
    items.push({
      level: "warning",
      title: `One-sided ${i.partial.ticker ?? ""} position from ${timeUtc(i.partial.startedAt)}`.replace("  ", " "),
      detail: "One leg confirmed, the other did not. There is no automatic unwind: retry, unwind or hold.",
      cycleId: i.partial.cycleId,
    });
  }

  for (const c of i.indexer?.chains ?? []) {
    if (!c.alive) {
      items.push({
        level: "warning",
        title: `Indexer stalled on ${c.name}`,
        detail: `No progress ${ago(ageSec(c.updatedAt, now))} (stale after ${i.indexer!.staleAfterSec} s). Chain charts and swaps for ${c.name} are out of date.`,
        cycleId: null,
      });
    }
  }

  // the feed pushes every stock to a chain together, so one item per chain: its freshest update
  const staleOracles = new Map<number, { name: string; ageSec: number; tickers: string[] }>();
  for (const o of i.oracles?.items ?? []) {
    if (!o.stale) continue;
    const entry = staleOracles.get(o.chainId) ?? { name: o.chainName, ageSec: o.ageSec, tickers: [] };
    entry.ageSec = Math.min(entry.ageSec, o.ageSec);
    entry.tickers.push(o.ticker);
    staleOracles.set(o.chainId, entry);
  }
  for (const o of staleOracles.values()) {
    items.push({
      level: "warning",
      title: `Price oracle stale on ${o.name}`,
      detail: `Last price push ${ago(o.ageSec)} for ${o.tickers.join(", ")}, past the ${Math.round(i.oracles!.staleAfterSec / 60)} min limit. Usually the feed blocked the chain after an RPC failure: see "A chain stopped receiving prices" in deploy/README.md.`,
      cycleId: null,
    });
  }

  // a venue that fails usually fails for every stock: one item per chain and message
  const venueErrors = new Map<string, { chain: string; message: string; tickers: string[]; cycleId: string }>();
  for (const m of i.markets ?? []) {
    if (m.view.priceError) {
      items.push({
        level: "warning",
        title: `No reference price for ${m.ticker}`,
        detail: `The price API failed (${m.view.priceError}); the bot trades nothing on ${m.ticker} until it recovers.`,
        cycleId: m.cycleId,
      });
    }
    for (const e of m.view.errors) {
      const key = `${e.chainId}|${e.message}`;
      const entry = venueErrors.get(key) ?? { chain: e.name || chainName(e.chainId), message: e.message, tickers: [], cycleId: m.cycleId };
      entry.tickers.push(m.ticker);
      venueErrors.set(key, entry);
    }
  }
  // the bot reads each venue through its own RPC (contracts/.env); the indexer uses separate ones,
  // so a healthy indexer on the same chain means the chain is fine and the bot's RPC is the problem
  for (const [key, v] of venueErrors) {
    const chainId = Number(key.split("|")[0]);
    const indexed = i.indexer?.chains.find((c) => c.chainId === chainId)?.alive === true;
    items.push({
      level: "warning",
      title: `Bot can't reach ${v.chain}`,
      detail:
        `The bot's RPC requests to ${v.chain} fail (${v.message.replace(/\.$/, "")}), so it leaves ${v.chain} out and compares only the other venues for ${v.tickers.join(", ")}.` +
        (indexed ? ` The chain itself is fine: the indexer still reads it through its own RPC. Check the bot's ${v.chain} RPC URL.` : ""),
      cycleId: v.cycleId,
    });
  }

  return items;
}
