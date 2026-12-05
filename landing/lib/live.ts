// Turns the public API's answers (docs/API.md) into the live panel's rows. Pure, so it is tested
// without a network. Only the fields read here are typed; anything missing shows as "n/a".

export type LiveStatus = {
  mode: "LIVE" | "DRY_RUN";
  session: { state: string; reason: string } | null;
  breakerOpen: boolean;
  cycleCount: number;
  firstCycleAt: string | null;
  priceSource: { source: string; provider: string | null } | null;
};
export type LiveHealth = { bot: { alive: boolean; lastCycleAgeSec: number | null } };
export type LiveTrade = { startedAt: string; ticker: string | null; outcome: string; actualNet: string | null; estimatedNet: string | null };

export type LiveRow = { k: string; v: string; tone?: "success" | "warning" | "danger" };
export type LiveView = { rows: LiveRow[]; simulated: boolean };

const SESSION: Record<string, string> = {
  REGULAR_HOURS: "regular hours",
  WEEKEND: "weekend",
  HOLIDAY: "holiday",
  PRE_MARKET: "pre-market",
  AFTER_HOURS: "after hours",
};

export function ago(sec: number): string {
  if (sec < 60) return `${Math.round(sec)}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 86_400) return `${Math.round(sec / 3600)}h ago`;
  return `${Math.round(sec / 86_400)}d ago`;
}

/** mUSDT has 6 decimals; amounts arrive as integer strings. */
export function musdt(raw: string): string {
  const n = Number(raw) / 1e6;
  const s = Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${n < 0 ? "−" : "+"}${s} mUSDT`;
}

const day = (iso: string) => new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function toLiveView(status: LiveStatus, health: LiveHealth, trade: LiveTrade | null): LiveView {
  const age = health.bot.lastCycleAgeSec;
  const rows: LiveRow[] = [
    health.bot.alive
      ? { k: "Bot", v: `Running, last cycle ${age === null ? "n/a" : ago(age)}`, tone: "success" }
      : { k: "Bot", v: age === null ? "No cycles yet" : `Stalled, last cycle ${ago(age)}`, tone: "danger" },
    { k: "Mode", v: status.mode === "LIVE" ? "Live trading" : "Dry run (simulates, sends nothing)" },
    {
      k: "Cycles",
      v: `${status.cycleCount.toLocaleString("en-US")}${status.firstCycleAt ? ` since ${day(status.firstCycleAt)} (UTC)` : ""}`,
    },
    status.session
      ? {
          k: "US Market",
          v: `${status.session.state === "OPEN" ? "Open" : "Closed"}, ${SESSION[status.session.reason] ?? status.session.reason.toLowerCase().replace(/_/g, " ")}`,
        }
      : { k: "US Market", v: "n/a" },
  ];
  if (status.breakerOpen) rows.push({ k: "Breaker", v: "Open: new trades paused", tone: "warning" });
  const net = trade?.actualNet ?? trade?.estimatedNet ?? null;
  rows.push(
    trade
      ? { k: "Latest Live Trade", v: `${trade.ticker ?? "n/a"}, ${day(trade.startedAt)}${net ? `, ${musdt(net)}` : ""}` }
      : { k: "Latest Live Trade", v: "None yet" },
  );
  return { rows, simulated: status.priceSource?.provider === "simulation" };
}
