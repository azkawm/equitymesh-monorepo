import type { Db } from "./client";

/**
 * Control settings: what an operator, a script or a chat AI may change while the bot runs.
 *
 *   - minimum net profit to trade, for every stock or for one
 *   - minimum cross-chain gap before a stock is considered at all, for every stock or for one
 *   - pause a chain (the bot stops reading and trading it)
 *   - focus: only these chains
 *
 * The bot loads them at the start of every cycle (resolveControl) and falls back to its own
 * defaults when there is nothing valid to apply. Risk limits (max trade size, daily loss, slippage,
 * circuit breaker) are NOT settings: nothing here can change them.
 *
 * The three tables are created here with IF NOT EXISTS and are deliberately NOT a numbered
 * migration: an older build must still open the database after a rollback (migrate() refuses a
 * newer schema version), and it simply never looks at these tables.
 */

/** A threshold above this would stop the bot trading altogether; a typo ("5000") is rejected instead. */
export const MAX_MIN_NET_PROFIT = 50;
/** 5%: above this the gap rule would switch a stock off rather than filter it. */
export const MAX_MIN_GAP_BPS = 500;
/** Pauses and focus end by themselves, so a forgotten chat command cannot quietly cripple the bot. */
export const DEFAULT_PAUSE_TTL_SEC = 24 * 3600;
export const MAX_TTL_SEC = 7 * 24 * 3600;
/** Arbitrage needs two venues. */
export const MIN_ACTIVE_CHAINS = 2;

const TABLES = [
  `CREATE TABLE IF NOT EXISTS control_settings (
    key        TEXT PRIMARY KEY,
    value      TEXT NOT NULL,
    expires_at INTEGER,
    updated_at INTEGER NOT NULL,
    actor      TEXT NOT NULL,
    reason     TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS control_log (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    at         INTEGER NOT NULL,
    actor      TEXT NOT NULL,
    action     TEXT NOT NULL,
    key        TEXT NOT NULL,
    old_value  TEXT,
    new_value  TEXT,
    expires_at INTEGER,
    reason     TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS control_applied (
    id        INTEGER PRIMARY KEY CHECK (id = 1),
    at        INTEGER NOT NULL,
    effective TEXT NOT NULL
  )`,
];

const ready = new WeakSet<Db>();
export async function ensureControlTables(db: Db): Promise<void> {
  if (ready.has(db)) return;
  await db.batch(TABLES, "write");
  ready.add(db);
}

// ---------------------------------------------------------------------------------------------
// types
// ---------------------------------------------------------------------------------------------

export interface ControlEntry<T> {
  value: T;
  /** ISO time, null = until changed */
  expiresAt: string | null;
  updatedAt: string;
  actor: string;
  reason: string | null;
}

/** What is stored and not expired. */
export interface ControlSettings {
  /** whole quote tokens (USD), decimal strings */
  minNetProfit: { global: ControlEntry<string> | null; perStock: Record<string, ControlEntry<string>> };
  /** whole basis points (100 = 1%), integer strings */
  minGapBps: { global: ControlEntry<string> | null; perStock: Record<string, ControlEntry<string>> };
  pausedChains: (ControlEntry<true> & { chainId: number })[];
  focus: ControlEntry<number[]> | null;
}

/** What the bot actually does with the settings, given the chains and stocks it trades. */
export interface EffectiveControl {
  /** chains the bot reads and trades this cycle */
  activeChainIds: number[];
  /** configured chains left out, with why */
  skippedChains: { chainId: number; why: "paused" | "not in focus" }[];
  /** per stock: the threshold in force (whole quote tokens), never below the bot's own default */
  minNetProfit: Record<string, string>;
  /** per stock: the minimum gap in basis points; 0 = no extra rule. Absent in records from older bots */
  minGapBps?: Record<string, number>;
  /** settings that could not be applied, and why (shown to the operator) */
  ignored: string[];
}

export interface ControlLogItem {
  id: number;
  at: string;
  actor: string;
  action: string;
  key: string;
  oldValue: string | null;
  newValue: string | null;
  expiresAt: string | null;
  reason: string | null;
}

export class ControlError extends Error {}

/** What the bot trades: needed to validate a command (unknown chain, too few chains left, ...). */
export interface ControlScope {
  chainIds: number[];
  tickers: string[];
}

export type ControlCommand =
  | { action: "set_min_net_profit"; value: string; ticker?: string; ttlSec?: number }
  | { action: "clear_min_net_profit"; ticker?: string }
  | { action: "set_min_gap"; bps: number; ticker?: string; ttlSec?: number }
  | { action: "clear_min_gap"; ticker?: string }
  | { action: "pause_chain"; chainId: number; ttlSec?: number }
  | { action: "resume_chain"; chainId: number }
  | { action: "focus_chains"; chainIds: number[]; ttlSec?: number }
  | { action: "clear_focus" }
  | { action: "reset" };

export interface ControlMeta {
  actor: string;
  reason?: string | null;
  now?: number;
}

// ---------------------------------------------------------------------------------------------
// read
// ---------------------------------------------------------------------------------------------

const iso = (ms: unknown) => (ms === null || ms === undefined ? null : new Date(Number(ms)).toISOString());
const K = {
  global: "min_net_profit",
  stock: (t: string) => `min_net_profit:${t}`,
  gap: "min_gap_bps",
  gapStock: (t: string) => `min_gap_bps:${t}`,
  pause: (id: number) => `pause:${id}`,
  focus: "focus",
};

export async function readControl(db: Db, now = Date.now()): Promise<ControlSettings> {
  await ensureControlTables(db);
  const rs = await db.execute({ sql: `SELECT key, value, expires_at, updated_at, actor, reason FROM control_settings WHERE expires_at IS NULL OR expires_at > ? ORDER BY key`, args: [now] });
  const out: ControlSettings = { minNetProfit: { global: null, perStock: {} }, minGapBps: { global: null, perStock: {} }, pausedChains: [], focus: null };
  for (const r of rs.rows) {
    const key = String(r.key);
    const base = { expiresAt: iso(r.expires_at), updatedAt: iso(r.updated_at)!, actor: String(r.actor), reason: r.reason === null ? null : String(r.reason) };
    if (key === K.global) out.minNetProfit.global = { ...base, value: String(r.value) };
    else if (key.startsWith("min_net_profit:")) out.minNetProfit.perStock[key.slice("min_net_profit:".length)] = { ...base, value: String(r.value) };
    else if (key === K.gap) out.minGapBps.global = { ...base, value: String(r.value) };
    else if (key.startsWith("min_gap_bps:")) out.minGapBps.perStock[key.slice("min_gap_bps:".length)] = { ...base, value: String(r.value) };
    else if (key.startsWith("pause:")) out.pausedChains.push({ ...base, value: true, chainId: Number(key.slice("pause:".length)) });
    else if (key === K.focus) out.focus = { ...base, value: String(r.value).split(",").filter(Boolean).map(Number) };
  }
  return out;
}

export async function controlLog(db: Db, limit = 20): Promise<ControlLogItem[]> {
  await ensureControlTables(db);
  const rs = await db.execute({ sql: `SELECT * FROM control_log ORDER BY id DESC LIMIT ?`, args: [Math.max(1, Math.min(200, Math.floor(limit)))] });
  return rs.rows.map((r) => ({
    id: Number(r.id),
    at: iso(r.at)!,
    actor: String(r.actor),
    action: String(r.action),
    key: String(r.key),
    oldValue: r.old_value === null ? null : String(r.old_value),
    newValue: r.new_value === null ? null : String(r.new_value),
    expiresAt: iso(r.expires_at),
    reason: r.reason === null ? null : String(r.reason),
  }));
}

// ---------------------------------------------------------------------------------------------
// resolve: settings -> what the bot does (pure)
// ---------------------------------------------------------------------------------------------

const DECIMAL = /^\d+(\.\d{1,6})?$/;
const num = (v: string) => Number(v);

/**
 * Applies the settings to what the bot trades. Never widens anything: a threshold only counts when
 * it is above the bot's own default (and at most MAX_MIN_NET_PROFIT), and a pause / focus that would
 * leave fewer than two chains is ignored as a whole (reported in `ignored`).
 */
export function resolveControl(settings: ControlSettings | null, scope: ControlScope, defaultMinNetProfit: string): EffectiveControl {
  const eff: EffectiveControl = {
    activeChainIds: [...scope.chainIds],
    skippedChains: [],
    minNetProfit: Object.fromEntries(scope.tickers.map((t) => [t, defaultMinNetProfit])),
    minGapBps: Object.fromEntries(scope.tickers.map((t) => [t, 0])),
    ignored: [],
  };
  if (!settings) return eff;

  // chains: focus first, then pauses
  const skipped = new Map<number, "paused" | "not in focus">();
  const focus = settings.focus?.value.filter((id) => scope.chainIds.includes(id)) ?? null;
  if (focus && focus.length >= MIN_ACTIVE_CHAINS) {
    for (const id of scope.chainIds) if (!focus.includes(id)) skipped.set(id, "not in focus");
  } else if (settings.focus) {
    eff.ignored.push(`focus ignored: it names fewer than ${MIN_ACTIVE_CHAINS} chains the bot trades`);
  }
  for (const p of settings.pausedChains) if (scope.chainIds.includes(p.chainId)) skipped.set(p.chainId, "paused");
  const active = scope.chainIds.filter((id) => !skipped.has(id));
  if (active.length >= MIN_ACTIVE_CHAINS) {
    eff.activeChainIds = active;
    eff.skippedChains = [...skipped].map(([chainId, why]) => ({ chainId, why }));
  } else if (skipped.size > 0) {
    eff.ignored.push(`pause / focus ignored: it would leave ${active.length} chain(s), arbitrage needs ${MIN_ACTIVE_CHAINS}`);
  }

  // thresholds: per stock beats global; only ever stricter than the default
  const floor = num(defaultMinNetProfit);
  for (const t of scope.tickers) {
    const entry = settings.minNetProfit.perStock[t] ?? settings.minNetProfit.global;
    if (!entry) continue;
    if (!DECIMAL.test(entry.value) || num(entry.value) > MAX_MIN_NET_PROFIT) {
      eff.ignored.push(`min net profit "${entry.value}" for ${t} ignored: not a number up to ${MAX_MIN_NET_PROFIT}`);
      continue;
    }
    if (num(entry.value) > floor) eff.minNetProfit[t] = entry.value;
  }

  // minimum gap: per stock beats global
  for (const t of scope.tickers) {
    const entry = settings.minGapBps?.perStock[t] ?? settings.minGapBps?.global;
    if (!entry) continue;
    if (!/^\d+$/.test(entry.value) || num(entry.value) > MAX_MIN_GAP_BPS) {
      eff.ignored.push(`min gap "${entry.value}" bps for ${t} ignored: not a whole number up to ${MAX_MIN_GAP_BPS}`);
      continue;
    }
    eff.minGapBps![t] = num(entry.value);
  }
  return eff;
}

// ---------------------------------------------------------------------------------------------
// write
// ---------------------------------------------------------------------------------------------

function ttl(ttlSec: number | undefined, fallback: number | null, now: number): number | null {
  if (ttlSec === undefined) return fallback === null ? null : now + fallback * 1000;
  if (!Number.isInteger(ttlSec) || ttlSec < 60 || ttlSec > MAX_TTL_SEC) throw new ControlError(`ttlSec must be a whole number from 60 to ${MAX_TTL_SEC} (7 days)`);
  return now + ttlSec * 1000;
}

async function currentValue(db: Db, key: string, now: number): Promise<string | null> {
  const rs = await db.execute({ sql: `SELECT value FROM control_settings WHERE key = ? AND (expires_at IS NULL OR expires_at > ?)`, args: [key, now] });
  return rs.rows.length ? String(rs.rows[0]!.value) : null;
}

/**
 * Validates and applies one command, and logs it. Throws ControlError (with a message for the
 * caller) when the command is not allowed. Returns the settings after the change.
 */
export async function applyControl(db: Db, cmd: ControlCommand, scope: ControlScope, meta: ControlMeta): Promise<ControlSettings> {
  await ensureControlTables(db);
  const now = meta.now ?? Date.now();
  const actor = meta.actor.trim().slice(0, 80);
  if (!actor) throw new ControlError("actor is required (who is making this change)");
  const reason = meta.reason?.trim().slice(0, 300) || null;
  const chain = (id: number) => {
    if (!scope.chainIds.includes(id)) throw new ControlError(`unknown chain ${id}; the bot trades ${scope.chainIds.join(", ")}`);
    return id;
  };
  const before = await readControl(db, now);

  type Change = { key: string; value: string | null; expiresAt: number | null };
  const changes: Change[] = [];
  switch (cmd.action) {
    case "set_min_net_profit": {
      if (!DECIMAL.test(cmd.value)) throw new ControlError(`value must be a plain number of quote tokens, e.g. "3" or "2.5"`);
      if (num(cmd.value) > MAX_MIN_NET_PROFIT) throw new ControlError(`value must be at most ${MAX_MIN_NET_PROFIT}: above that the bot would never trade`);
      if (cmd.ticker !== undefined && !scope.tickers.includes(cmd.ticker)) throw new ControlError(`unknown stock ${cmd.ticker}; the bot trades ${scope.tickers.join(", ")}`);
      changes.push({ key: cmd.ticker ? K.stock(cmd.ticker) : K.global, value: cmd.value, expiresAt: ttl(cmd.ttlSec, null, now) });
      break;
    }
    case "clear_min_net_profit":
      changes.push({ key: cmd.ticker ? K.stock(cmd.ticker) : K.global, value: null, expiresAt: null });
      break;
    case "set_min_gap": {
      if (!Number.isInteger(cmd.bps) || cmd.bps < 0) throw new ControlError(`bps must be a whole number of basis points, e.g. 150 for 1.5%`);
      if (cmd.bps > MAX_MIN_GAP_BPS) throw new ControlError(`bps must be at most ${MAX_MIN_GAP_BPS} (${MAX_MIN_GAP_BPS / 100}%)`);
      if (cmd.ticker !== undefined && !scope.tickers.includes(cmd.ticker)) throw new ControlError(`unknown stock ${cmd.ticker}; the bot trades ${scope.tickers.join(", ")}`);
      changes.push({ key: cmd.ticker ? K.gapStock(cmd.ticker) : K.gap, value: String(cmd.bps), expiresAt: ttl(cmd.ttlSec, null, now) });
      break;
    }
    case "clear_min_gap":
      changes.push({ key: cmd.ticker ? K.gapStock(cmd.ticker) : K.gap, value: null, expiresAt: null });
      break;
    case "pause_chain": {
      const id = chain(cmd.chainId);
      const after: ControlSettings = { ...before, pausedChains: [...before.pausedChains.filter((p) => p.chainId !== id), { chainId: id, value: true, expiresAt: null, updatedAt: "", actor, reason }] };
      const eff = resolveControl(after, scope, "0");
      if (eff.activeChainIds.includes(id)) throw new ControlError(`cannot pause chain ${id}: fewer than ${MIN_ACTIVE_CHAINS} chains would stay active`);
      changes.push({ key: K.pause(id), value: "1", expiresAt: ttl(cmd.ttlSec, DEFAULT_PAUSE_TTL_SEC, now) });
      break;
    }
    case "resume_chain":
      changes.push({ key: K.pause(chain(cmd.chainId)), value: null, expiresAt: null });
      break;
    case "focus_chains": {
      const ids = [...new Set(cmd.chainIds.map(chain))];
      if (ids.length < MIN_ACTIVE_CHAINS) throw new ControlError(`focus needs at least ${MIN_ACTIVE_CHAINS} chains`);
      const stillActive = ids.filter((id) => !before.pausedChains.some((p) => p.chainId === id));
      if (stillActive.length < MIN_ACTIVE_CHAINS) throw new ControlError(`with the current pauses only ${stillActive.length} of these chains would be active; resume a chain first`);
      changes.push({ key: K.focus, value: ids.join(","), expiresAt: ttl(cmd.ttlSec, DEFAULT_PAUSE_TTL_SEC, now) });
      break;
    }
    case "clear_focus":
      changes.push({ key: K.focus, value: null, expiresAt: null });
      break;
    case "reset": {
      const rs = await db.execute({ sql: `SELECT key FROM control_settings`, args: [] });
      for (const r of rs.rows) changes.push({ key: String(r.key), value: null, expiresAt: null });
      break;
    }
  }

  const statements = [];
  for (const c of changes) {
    const old = await currentValue(db, c.key, now);
    if (c.value === null) statements.push({ sql: `DELETE FROM control_settings WHERE key = ?`, args: [c.key] });
    else {
      statements.push({
        sql: `INSERT INTO control_settings (key, value, expires_at, updated_at, actor, reason) VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT (key) DO UPDATE SET value = excluded.value, expires_at = excluded.expires_at, updated_at = excluded.updated_at, actor = excluded.actor, reason = excluded.reason`,
        args: [c.key, c.value, c.expiresAt, now, actor, reason],
      });
    }
    if (old !== null || c.value !== null) {
      statements.push({
        sql: `INSERT INTO control_log (at, actor, action, key, old_value, new_value, expires_at, reason) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        args: [now, actor, cmd.action, c.key, old, c.value, c.expiresAt, reason],
      });
    }
  }
  if (statements.length > 0) await db.batch(statements, "write");
  return readControl(db, now);
}

// ---------------------------------------------------------------------------------------------
// what the bot applied (written by the bot, shown by the API)
// ---------------------------------------------------------------------------------------------

/** What the bot applied this cycle, and everything it is configured to trade (the scope commands are checked against). */
export interface AppliedControl {
  at: string;
  effective: EffectiveControl;
  scope: ControlScope;
  defaultMinNetProfit: string;
}

export async function recordApplied(db: Db, applied: Omit<AppliedControl, "at">, now = Date.now()): Promise<void> {
  await ensureControlTables(db);
  await db.execute({
    sql: `INSERT INTO control_applied (id, at, effective) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET at = excluded.at, effective = excluded.effective`,
    args: [now, JSON.stringify(applied)],
  });
}

export async function lastApplied(db: Db): Promise<AppliedControl | null> {
  await ensureControlTables(db);
  const rs = await db.execute(`SELECT at, effective FROM control_applied WHERE id = 1`);
  if (rs.rows.length === 0) return null;
  return { at: iso(rs.rows[0]!.at)!, ...(JSON.parse(String(rs.rows[0]!.effective)) as Omit<AppliedControl, "at">) };
}
