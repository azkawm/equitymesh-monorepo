import type { User } from "@equitymesh/db";
import { bps, priceE8, rate, units, usdt } from "../../format";
import { LIMITS } from "./config";
import type { ToolSpec } from "./openrouter";

// The assistant's tools (docs/AI_SPEC.md section 7), and nothing else.
//
// Read tools: GET the read-only API and return compact JSON with units already converted (R8), so the
// model never does decimal math. Change tools: never send anything. They validate the arguments and
// queue a proposal; the user confirms it in the UI and only then the server calls the control API
// (confirm.ts). The text the user confirms is written here, by code, not by the model.

export type ControlBody =
  | { action: "set_min_net_profit"; value: string; ticker?: string; ttlSec?: number }
  | { action: "clear_min_net_profit"; ticker?: string }
  | { action: "set_min_gap"; bps: number; ticker?: string; ttlSec?: number }
  | { action: "clear_min_gap"; ticker?: string }
  | { action: "pause_chain"; chainId: number; ttlSec?: number }
  | { action: "resume_chain"; chainId: number }
  | { action: "focus_chains"; chainIds: number[]; ttlSec?: number }
  | { action: "clear_focus" }
  | { action: "reset" };

export interface Proposal {
  body: ControlBody;
  /** what the user confirms, written by code */
  summary: string;
  reason: string;
}

export interface ToolContext {
  user: User;
  /** base URL of the read-only API */
  readBase: string;
  fetchImpl: typeof fetch;
  /** change tools add here; the turn turns them into one pending change */
  proposals: Proposal[];
}

export class ToolInputError extends Error {}

const READ_TIMEOUT_MS = 10_000;

// ---------------------------------------------------------------------------------------------
// tool specs (JSON schema for the model)
// ---------------------------------------------------------------------------------------------

const WINDOW = { type: "string", enum: ["1h", "24h", "7d", "30d", "all"], description: "time window" };
const TICKER = { type: "string", description: "stock ticker in capitals, e.g. NVDA (get_bot_settings lists the stocks)" };
const TTL = { type: "integer", description: "optional: seconds until the setting ends by itself (60 to 604800)" };
const REASON = { type: "string", description: "the user's own reason, or a short faithful summary of their words" };
const CHAIN = { type: "integer", description: "chain id of a chain the bot trades (listed in the system prompt and by get_bot_settings)" };

const fn = (name: string, description: string, properties: Record<string, unknown> = {}, required: string[] = []): ToolSpec => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties, required, additionalProperties: false } },
});

export const READ_TOOLS: ToolSpec[] = [
  fn("get_bot_settings", "Current control settings, what the bot applied in its latest cycle, the limits, and the latest changes."),
  fn("get_metrics", "Profit, trade counts, success rate and why the bot did not trade, over a window.", { window: WINDOW, ticker: TICKER }, ["window"]),
  fn("get_gap", "How one stock's cross-chain price gap moved over a window.", { ticker: TICKER, window: WINDOW }, ["ticker", "window"]),
  fn("get_markets", "Current price of every stock on each chain, the gap, and the reference price."),
  fn("get_trades", "Recent trades with both legs and explorer links.", { limit: { type: "integer", minimum: 1, maximum: 20 }, ticker: TICKER }),
  fn("get_swaps", "Recent on-chain swaps on our pools (bot, noise trader, others).", {
    limit: { type: "integer", minimum: 1, maximum: 20 },
    ticker: TICKER,
    trader: { type: "string", enum: ["bot", "noise", "other"] },
  }),
  fn("get_inventory", "What the bot holds on each chain and what it is worth."),
  fn("get_health", "Is the bot running, its mode (dry run or live), the market session and the circuit breaker."),
  fn("get_cycle", "One bot cycle in detail: proposal, risk checks, costs, legs.", { id: { type: "string", description: "cycle id (UUID)" } }, ["id"]),
];

export const CHANGE_TOOLS: ToolSpec[] = [
  fn(
    "set_min_net_profit",
    "Propose a minimum net profit (mUSDT) the bot needs before it trades, for every stock or one. Only takes effect when stricter than the bot's own minimum. The user confirms before anything changes.",
    { value: { type: "string", description: 'mUSDT, e.g. "3" or "2.5"; 0 to 50' }, ticker: TICKER, ttlSec: TTL, reason: REASON },
    ["value", "reason"],
  ),
  fn("clear_min_net_profit", "Propose removing a minimum net profit setting (every stock, or one stock's).", { ticker: TICKER, reason: REASON }, ["reason"]),
  fn(
    "set_min_gap",
    "Propose a minimum cross-chain gap: a stock is only considered when its gap is at least this many percent. For every stock or one. The user confirms first.",
    { percent: { type: "number", description: "0 to 5, at most 2 decimals, e.g. 1.5" }, ticker: TICKER, ttlSec: TTL, reason: REASON },
    ["percent", "reason"],
  ),
  fn("clear_min_gap", "Propose removing a minimum gap setting (every stock, or one stock's).", { ticker: TICKER, reason: REASON }, ["reason"]),
  fn("pause_chain", "Propose pausing a chain (not read, not traded). 24 hours unless ttlSec. At least 2 chains must stay active.", { chainId: CHAIN, ttlSec: TTL, reason: REASON }, ["chainId", "reason"]),
  fn("resume_chain", "Propose resuming a paused chain.", { chainId: CHAIN, reason: REASON }, ["chainId", "reason"]),
  fn(
    "focus_chains",
    "Propose trading only on these chains (2 or more). 24 hours unless ttlSec.",
    { chainIds: { type: "array", items: CHAIN, minItems: 2 }, ttlSec: TTL, reason: REASON },
    ["chainIds", "reason"],
  ),
  fn("clear_focus", "Propose ending a focus, so every chain the bot trades is used again.", { reason: REASON }, ["reason"]),
  fn("reset_settings", "Propose resetting every control setting to the bot's own defaults.", { reason: REASON }, ["reason"]),
];

const CHANGE_NAMES = new Set(CHANGE_TOOLS.map((t) => t.function.name));
export const isChangeTool = (name: string) => CHANGE_NAMES.has(name);

// ---------------------------------------------------------------------------------------------
// read helpers
// ---------------------------------------------------------------------------------------------

async function getJson<T>(ctx: ToolContext, path: string): Promise<T> {
  let res: Response;
  try {
    res = await ctx.fetchImpl(`${ctx.readBase}/api${path}`, { cache: "no-store", signal: AbortSignal.timeout(READ_TIMEOUT_MS) });
  } catch {
    throw new Error("data unavailable: the API did not answer");
  }
  if (!res.ok) {
    const msg = ((await res.json().catch(() => null)) as { error?: string } | null)?.error;
    throw new Error(res.status === 404 ? (msg ?? "not found") : `data unavailable: API answered ${res.status}`);
  }
  return (await res.json()) as T;
}

/* eslint-disable @typescript-eslint/no-explicit-any -- API JSON is read loosely and reshaped field by field */
const top = (rec: Record<string, number>, n = 6) =>
  Object.entries(rec)
    .sort((a, b) => b[1] - a[1])
    .slice(0, n)
    .map(([reason, count]) => ({ reason, count }));
const nameOf = (chains: { chainId: number; name: string }[] | undefined, id: number | null) => (id === null ? null : (chains?.find((c) => c.chainId === id)?.name ?? `chain ${id}`));

async function controlView(ctx: ToolContext): Promise<any> {
  return getJson<any>(ctx, "/control");
}

const read: Record<string, (ctx: ToolContext, a: any) => Promise<unknown>> = {
  async get_bot_settings(ctx) {
    const v = await controlView(ctx);
    const chains = v.applied?.chains as { chainId: number; name: string }[] | undefined;
    const entry = (e: any, fmt: (x: string) => string) => (e ? { value: fmt(e.value), until: e.expiresAt ?? "until changed", by: e.actor, reason: e.reason } : null);
    const gapPct = (x: string) => `${Number(x) / 100}%`;
    const mnp = (x: string) => `${x} mUSDT`;
    return {
      changesEnabled: v.writable,
      limits: { maxMinNetProfit: `${v.limits.maxMinNetProfit} mUSDT`, maxMinGap: `${(v.limits.maxMinGapBps ?? 500) / 100}%`, minActiveChains: v.limits.minActiveChains, defaultPauseHours: v.limits.defaultPauseTtlSec / 3600 },
      stored: {
        minNetProfit: { allStocks: entry(v.settings.minNetProfit.global, mnp), perStock: Object.fromEntries(Object.entries(v.settings.minNetProfit.perStock).map(([t, e]) => [t, entry(e, mnp)])) },
        minGap: { allStocks: entry(v.settings.minGapBps?.global, gapPct), perStock: Object.fromEntries(Object.entries(v.settings.minGapBps?.perStock ?? {}).map(([t, e]) => [t, entry(e, gapPct)])) },
        pausedChains: v.settings.pausedChains.map((p: any) => ({ chain: nameOf(chains, p.chainId), chainId: p.chainId, until: p.expiresAt, by: p.actor, reason: p.reason })),
        focus: v.settings.focus ? { chains: v.settings.focus.value.map((id: number) => nameOf(chains, id)), until: v.settings.focus.expiresAt } : null,
      },
      appliedByBot: v.applied
        ? {
            at: v.applied.at,
            botDefaultMinNetProfit: `${v.applied.defaultMinNetProfit} mUSDT`,
            tradingChains: v.applied.effective.activeChainIds.map((id: number) => ({ chainId: id, name: nameOf(chains, id) })),
            skippedChains: v.applied.effective.skippedChains.map((s: any) => ({ chain: nameOf(chains, s.chainId), why: s.why })),
            minNetProfitPerStock: Object.fromEntries(Object.entries(v.applied.effective.minNetProfit).map(([t, x]) => [t, `${x} mUSDT`])),
            minGapPerStock: Object.fromEntries(Object.entries(v.applied.effective.minGapBps ?? {}).map(([t, x]) => [t, (x as number) > 0 ? `${(x as number) / 100}%` : "none"])),
            ignored: v.applied.effective.ignored,
            stocks: v.applied.scope.tickers,
          }
        : "the bot has not reported yet",
      recentChanges: (v.log ?? []).slice(0, 5).map((l: any) => ({ at: l.at, by: l.actor, action: l.action, setting: l.key, reason: l.reason })),
    };
  },

  async get_metrics(ctx, a) {
    const m = await getJson<any>(ctx, `/metrics?window=${encodeURIComponent(a.window ?? "24h")}${a.ticker ? `&ticker=${encodeURIComponent(a.ticker)}` : ""}`);
    return {
      window: m.window === "all" ? "all time" : `last ${m.window}`,
      ticker: a.ticker ?? "all stocks",
      cycles: m.cycles,
      realizedNet: usdt(m.pnl.actualNet, true),
      estimatedNetOfLiveTrades: usdt(m.pnl.estimatedNet, true),
      liveTrades: m.pnl.trades,
      execution: { attempted: m.execution.attempted, executed: m.execution.executed, partial: m.execution.partial, failed: m.execution.failed, successRate: rate(m.execution.successRate), dryRunSimulations: m.execution.simulated },
      decisions: { opportunities: m.opportunities, approved: m.approved, rejected: m.rejected },
      rejectionsByReason: top(m.rejectionsByReason),
      noTradeByReason: top(m.noActionByReason),
      averageGapBeforeToAfterOnExecutedTrades: `${bps(m.gap.avgBeforeBps)} -> ${bps(m.gap.avgAfterBps)}`,
      perStock: m.perStock.map((p: any) => ({ ticker: p.ticker, evaluations: p.evaluations, opportunities: p.opportunities, trades: p.trades, realizedNet: usdt(p.actualNet, true), lastGap: bps(p.lastGapBps) })),
    };
  },

  async get_gap(ctx, a) {
    const g = await getJson<any>(ctx, `/prices/gap?ticker=${encodeURIComponent(a.ticker)}&window=${encodeURIComponent(a.window ?? "24h")}`);
    const items = (g.items as any[]).filter((s) => s.gapBps !== null);
    if (items.length === 0) return { ticker: a.ticker, window: a.window, samples: 0, note: "no gap data in this window" };
    const vals = items.map((s) => s.gapBps as number);
    const step = Math.max(1, Math.ceil(items.length / 12));
    return {
      ticker: a.ticker,
      window: `last ${a.window}`,
      interval: g.interval,
      samples: items.length,
      latest: { at: items.at(-1).t, gap: bps(items.at(-1).gapBps) },
      max: bps(Math.max(...vals)),
      min: bps(Math.min(...vals)),
      average: bps(Math.round(vals.reduce((x, y) => x + y, 0) / vals.length)),
      trend: items.filter((_, i) => i % step === 0 || i === items.length - 1).map((s) => ({ at: s.t, gap: bps(s.gapBps), cheapestChainId: s.cheapestChainId, richestChainId: s.richestChainId })),
    };
  },

  async get_markets(ctx) {
    const r = await getJson<any>(ctx, "/markets");
    return (r.items as any[]).map((m) => ({
      ticker: m.ticker,
      asOf: m.view.takenAt,
      gap: bps(m.view.gapBps),
      reference: m.view.reference ? { price: `${priceE8(m.view.reference.stockPriceE8)} mUSDT`, simulated: m.view.reference.provider === "simulation", ageSec: m.view.reference.ageSec } : null,
      venues: m.view.venues.map((v: any) => ({ chain: v.name, chainId: v.chainId, mid: `${priceE8(v.midPriceE8)} mUSDT`, vsReference: bps(v.deviationBps), hookPaused: v.paused })),
      unreadableChains: m.view.errors.map((e: any) => ({ chain: e.name, error: e.message })),
      priceError: m.view.priceError,
    }));
  },

  async get_trades(ctx, a) {
    const limit = Math.min(20, Math.max(1, Number(a.limit) || 10));
    const r = await getJson<any>(ctx, `/trades?limit=${limit}${a.ticker ? `&ticker=${encodeURIComponent(a.ticker)}` : ""}`);
    return (r.items as any[]).map((t) => ({
      cycleId: t.cycleId,
      at: t.startedAt,
      ticker: t.ticker,
      mode: t.mode === "LIVE" ? "live" : "dry run (simulated, nothing sent)",
      outcome: t.outcome,
      size: usdt(t.quoteIn),
      net: t.actualNet !== null ? { realized: usdt(t.actualNet, true) } : { estimated: usdt(t.estimatedNet, true) },
      gapBeforeToAfter: `${bps(t.gapBps)} -> ${bps(t.gapAfterBps)}`,
      legs: t.legs.map((l: any) => ({ side: l.side.toLowerCase(), chain: l.chainName, status: l.status, tx: l.explorerUrl })),
    }));
  },

  async get_swaps(ctx, a) {
    const limit = Math.min(20, Math.max(1, Number(a.limit) || 10));
    const q = new URLSearchParams({ limit: String(limit) });
    if (a.ticker) q.set("ticker", a.ticker);
    if (a.trader) q.set("trader", a.trader);
    const r = await getJson<any>(ctx, `/swaps?${q}`);
    return (r.items as any[]).map((s) => ({
      at: s.time,
      chain: s.chainName,
      ticker: s.ticker,
      trader: s.traderLabel,
      side: s.side === "BUY" ? "buy" : "sell",
      stock: `${units(s.stockAmount, 18, 4)} ${s.ticker}`,
      quote: usdt(s.quoteAmount),
      price: `${priceE8(s.priceE8)} mUSDT`,
      tx: s.explorerUrl,
    }));
  },

  async get_inventory(ctx) {
    const [inv, status] = await Promise.all([getJson<any>(ctx, "/inventory"), getJson<any>(ctx, "/status")]);
    if (!inv) return { note: "no inventory recorded yet" };
    return {
      asOf: inv.at,
      total: usdt(inv.total),
      chains: inv.chains.map((c: any) => ({
        chain: nameOf(status.chains, c.chainId),
        total: usdt(c.total),
        mUSDT: units(c.quote, 6),
        stocks: c.stocks.map((s: any) => ({ ticker: s.ticker, balance: units(s.balance, 18, 4), value: s.value === null ? "n/a" : usdt(s.value) })),
        gasEth: units(c.ethWei, 18, 5),
      })),
    };
  },

  async get_health(ctx) {
    const [h, s] = await Promise.all([getJson<any>(ctx, "/health"), getJson<any>(ctx, "/status")]);
    return {
      botRunning: h.bot.alive,
      lastCycle: h.bot.lastCycleAt,
      lastCycleAgeSec: h.bot.lastCycleAgeSec,
      circuitBreakerOpen: h.bot.breakerOpen,
      mode: s.mode === "LIVE" ? "live trading" : s.mode === "DRY_RUN" ? "dry run (simulates, sends nothing)" : s.mode,
      usMarket: s.session ? `${s.session.state.toLowerCase()} (${String(s.session.reason).toLowerCase().replace(/_/g, " ")})` : null,
      referencePrices: s.priceSource?.provider === "simulation" ? "simulated (demo price simulator)" : (s.priceSource?.provider ?? s.priceSource?.source ?? null),
      cycleCount: s.cycleCount,
      chains: s.chains,
      network: "testnets only",
    };
  },

  async get_cycle(ctx, a) {
    if (typeof a.id !== "string" || !/^[0-9a-f-]{8,64}$/i.test(a.id)) throw new ToolInputError("id must be a cycle id (UUID)");
    const c = await getJson<any>(ctx, `/cycles/${a.id}`);
    const qd = c.assets?.quoteDecimals ?? 6;
    return {
      cycleId: c.cycleId,
      at: c.startedAt,
      mode: c.mode,
      outcome: c.outcome,
      reason: c.reasonCode,
      ticker: c.ticker,
      gap: c.market ? bps(c.market.gapBps) : null,
      proposal: c.proposal
        ? { action: c.proposal.action, buyChainId: c.proposal.buyChainId, sellChainId: c.proposal.sellChainId, size: c.proposal.quoteIn ? `${units(c.proposal.quoteIn, qd)} mUSDT` : null }
        : null,
      riskChecks: (c.risk?.checks ?? []).map((k: any) => ({ check: k.name, passed: k.pass, detail: k.detail })),
      net: c.costs ? { estimated: c.costs.estimated ? `${units(c.costs.estimated.net, qd)} mUSDT` : null, actual: c.costs.actual ? `${units(c.costs.actual.net, qd)} mUSDT` : null } : null,
      errors: c.errors,
    };
  },
};
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------------------------
// change tools: validate, describe, queue (never send)
// ---------------------------------------------------------------------------------------------

const TICKER_RE = /^[A-Z0-9]{1,8}$/;

function duration(ttlSec: number | undefined, fallback: string): string {
  if (ttlSec === undefined) return fallback;
  if (ttlSec % 86_400 === 0) return `for ${ttlSec / 86_400} day${ttlSec === 86_400 ? "" : "s"}`;
  if (ttlSec % 3600 === 0) return `for ${ttlSec / 3600} hour${ttlSec === 3600 ? "" : "s"}`;
  if (ttlSec % 60 === 0) return `for ${ttlSec / 60} minutes`;
  return `for ${ttlSec} seconds`;
}

function checkTtl(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Number.isInteger(v) || (v as number) < 60 || (v as number) > 604_800) throw new ToolInputError("ttlSec must be a whole number from 60 to 604800 (7 days)");
  return v as number;
}

function checkTicker(v: unknown, stocks: string[]): string | undefined {
  if (v === undefined || v === null || v === "") return undefined;
  const t = String(v).toUpperCase();
  if (!TICKER_RE.test(t) || (stocks.length > 0 && !stocks.includes(t))) throw new ToolInputError(`unknown stock ${String(v)}; the bot trades ${stocks.join(", ")}`);
  return t;
}

function checkReason(v: unknown): string {
  const r = typeof v === "string" ? v.trim() : "";
  if (!r) throw new ToolInputError("reason is required: the user's words or a short summary of them");
  return r.slice(0, 300);
}

async function scope(ctx: ToolContext): Promise<{ chains: { chainId: number; name: string }[]; stocks: string[] }> {
  const v = await controlView(ctx);
  if (!v.applied) throw new ToolInputError("the bot has not reported what it trades yet; changes are possible after its next cycle");
  return { chains: v.applied.chains, stocks: v.applied.scope.tickers };
}

const chainLabel = (chains: { chainId: number; name: string }[], id: unknown) => {
  const c = chains.find((x) => x.chainId === id);
  if (!c) throw new ToolInputError(`unknown chain ${String(id)}; the bot trades ${chains.map((x) => `${x.name} (${x.chainId})`).join(", ")}`);
  return c;
};

/* eslint-disable @typescript-eslint/no-explicit-any */
const change: Record<string, (ctx: ToolContext, a: any) => Promise<Omit<Proposal, "reason">>> = {
  async set_min_net_profit(ctx, a) {
    const value = String(a.value ?? "").trim();
    if (!/^\d+(\.\d{1,6})?$/.test(value) || Number(value) > 50) throw new ToolInputError('value must be mUSDT from 0 to 50, e.g. "3"');
    const { stocks } = await scope(ctx);
    const ticker = checkTicker(a.ticker, stocks);
    const ttlSec = checkTtl(a.ttlSec);
    return {
      body: { action: "set_min_net_profit", value, ...(ticker ? { ticker } : {}), ...(ttlSec ? { ttlSec } : {}) },
      summary: `Set the minimum net profit to ${value} mUSDT for ${ticker ?? "every stock"} ${duration(ttlSec, "until changed")}${ticker ? " (other stocks unchanged)" : ""}.`,
    };
  },
  async clear_min_net_profit(ctx, a) {
    const { stocks } = await scope(ctx);
    const ticker = checkTicker(a.ticker, stocks);
    return { body: { action: "clear_min_net_profit", ...(ticker ? { ticker } : {}) }, summary: `Remove the minimum net profit setting for ${ticker ?? "every stock"}.` };
  },
  async set_min_gap(ctx, a) {
    const percent = Number(a.percent);
    const b = Math.round(percent * 100);
    if (!Number.isFinite(percent) || percent < 0 || percent > 5 || Math.abs(percent * 100 - b) > 1e-6) throw new ToolInputError("percent must be from 0 to 5 with at most 2 decimals, e.g. 1.5");
    const { stocks } = await scope(ctx);
    const ticker = checkTicker(a.ticker, stocks);
    const ttlSec = checkTtl(a.ttlSec);
    return {
      body: { action: "set_min_gap", bps: b, ...(ticker ? { ticker } : {}), ...(ttlSec ? { ttlSec } : {}) },
      summary: `Only consider ${ticker ?? "a stock"} when its cross-chain gap is at least ${b / 100}% ${duration(ttlSec, "until changed")}${ticker ? " (other stocks unchanged)" : " (every stock)"}.`,
    };
  },
  async clear_min_gap(ctx, a) {
    const { stocks } = await scope(ctx);
    const ticker = checkTicker(a.ticker, stocks);
    return { body: { action: "clear_min_gap", ...(ticker ? { ticker } : {}) }, summary: `Remove the minimum gap setting for ${ticker ?? "every stock"}.` };
  },
  async pause_chain(ctx, a) {
    const { chains } = await scope(ctx);
    const c = chainLabel(chains, a.chainId);
    const ttlSec = checkTtl(a.ttlSec);
    return { body: { action: "pause_chain", chainId: c.chainId, ...(ttlSec ? { ttlSec } : {}) }, summary: `Pause ${c.name} ${duration(ttlSec, "for 24 hours")}: the bot will not read or trade it.` };
  },
  async resume_chain(ctx, a) {
    const { chains } = await scope(ctx);
    const c = chainLabel(chains, a.chainId);
    return { body: { action: "resume_chain", chainId: c.chainId }, summary: `Resume ${c.name}.` };
  },
  async focus_chains(ctx, a) {
    const { chains } = await scope(ctx);
    if (!Array.isArray(a.chainIds) || new Set(a.chainIds).size < 2) throw new ToolInputError("focus needs at least 2 different chains");
    const picked = [...new Set(a.chainIds as unknown[])].map((id) => chainLabel(chains, id));
    const ttlSec = checkTtl(a.ttlSec);
    return {
      body: { action: "focus_chains", chainIds: picked.map((c) => c.chainId), ...(ttlSec ? { ttlSec } : {}) },
      summary: `Trade only on ${picked.map((c) => c.name).join(" and ")} ${duration(ttlSec, "for 24 hours")}.`,
    };
  },
  async clear_focus() {
    return { body: { action: "clear_focus" }, summary: "End the focus: trade on every chain again (paused chains stay paused)." };
  },
  async reset_settings() {
    return { body: { action: "reset" }, summary: "Reset every control setting (thresholds, minimum gaps, pauses, focus) to the bot's own defaults." };
  },
};
/* eslint-enable @typescript-eslint/no-explicit-any */

// ---------------------------------------------------------------------------------------------
// dispatch
// ---------------------------------------------------------------------------------------------

/**
 * Runs one tool call and returns the text the model sees. Read results are labelled as data and cut
 * to a fixed size; errors come back as text so the model can tell the user (it never sees a stack).
 */
export async function runTool(ctx: ToolContext, name: string, rawArgs: string): Promise<string> {
  let args: unknown;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return JSON.stringify({ error: "arguments were not valid JSON" });
  }
  if (typeof args !== "object" || args === null || Array.isArray(args)) return JSON.stringify({ error: "arguments must be an object" });
  try {
    if (name in read) {
      const data = await read[name]!(ctx, args);
      const text = JSON.stringify({ data });
      return text.length > LIMITS.toolResultChars ? `${text.slice(0, LIMITS.toolResultChars)}…(cut)` : text;
    }
    if (name in change) {
      if (ctx.user.role !== "operator") return JSON.stringify({ error: "this user has the viewer role and cannot change settings" });
      const reason = checkReason((args as { reason?: unknown }).reason);
      const p = await change[name]!(ctx, args);
      ctx.proposals.push({ ...p, reason });
      return JSON.stringify({ status: "awaiting_user_confirmation", willDo: p.summary, note: "Nothing has changed yet. The user must confirm it in the card shown under your reply." });
    }
    return JSON.stringify({ error: `no tool named ${name}` });
  } catch (err) {
    if (err instanceof ToolInputError) return JSON.stringify({ error: err.message });
    return JSON.stringify({ error: err instanceof Error ? err.message : "the tool failed" });
  }
}
