import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Policy } from "../config/policy";
import type { CycleResult } from "../cycle";
import { stockToQuote } from "../math/price";
import { quote as fmtQuote, stock as fmtStock } from "../util/format";

/**
 * Circuit breaker (BOT_SPEC.md section 3.4). Opens on:
 *   - an unresolved PARTIAL fill                  -> UNRESOLVED_PARTIAL
 *   - a leg whose receipt never arrived           -> LEG_TIMEOUT_UNRESOLVED (tx hash kept)
 *   - N consecutive execution failures            -> CONSECUTIVE_FAILURES
 *   - realized loss over 24h above the limit      -> DAILY_LOSS_LIMIT
 *   - inventory below minimum on any chain        -> LOW_INVENTORY (quote token, or any stock by USD value)
 * RPC / strategy / risk errors do NOT count: those ticks are simply retried next time.
 * State is persisted, so restarting the bot never silently closes an open breaker.
 * Only an operator closes it (`--resume`).
 */

export interface BreakerState {
  version: typeof BREAKER_STATE_VERSION;
  open: boolean;
  reason: string | null;
  detail: string | null;
  openedAt: string | null;
  consecutiveFailed: number;
  /** Realized net per executed cycle (quote raw, mUSDT, as string), pruned to the last 24h. */
  pnl: { at: string; net: string }[];
  /** Transactions whose outcome is unknown (receipt timeout). Check them before resuming. */
  pendingTx: { chainId: number; hash: string; since: string }[];
}

/** Execution failures that count toward CONSECUTIVE_FAILURES. */
const EXECUTION_FAILURE_CODES = new Set(["BOTH_LEGS_FAILED", "LEG_SIMULATION_FAILED", "EXECUTION_ERROR"]);
const DAY_MS = 24 * 60 * 60 * 1000;
/** v1 = mUSD deployment, v2 = mIDR (2 decimals), v3 = mUSDT (6 decimals) with several stocks. */
export const BREAKER_STATE_VERSION = 3;

export function emptyBreakerState(): BreakerState {
  return { version: BREAKER_STATE_VERSION, open: false, reason: null, detail: null, openedAt: null, consecutiveFailed: 0, pnl: [], pendingTx: [] };
}

export class CircuitBreaker {
  private s: BreakerState;

  constructor(
    private readonly file: string,
    private readonly policy: Readonly<Policy>,
    private readonly now: () => number = Date.now,
  ) {
    this.s = existsSync(file) ? CircuitBreaker.load(file) : emptyBreakerState();
  }

  /** Refuses a state file from another version: its PnL amounts would be in the wrong units. */
  private static load(file: string): BreakerState {
    const s = JSON.parse(readFileSync(file, "utf8")) as { version?: unknown };
    if (s.version !== BREAKER_STATE_VERSION) {
      throw new Error(
        `${file} has state version ${String(s.version)}, expected ${BREAKER_STATE_VERSION} (amounts changed units with the quote token). ` +
          "Check it, move it away (e.g. to breaker.v1.json) and restart.",
      );
    }
    return s as BreakerState;
  }

  get state(): Readonly<BreakerState> {
    return this.s;
  }

  isOpen(): boolean {
    return this.s.open;
  }

  /** Realized net over the last 24h (quote raw). */
  dailyNet(): bigint {
    const cutoff = this.now() - DAY_MS;
    return this.s.pnl.filter((p) => Date.parse(p.at) >= cutoff).reduce((sum, p) => sum + BigInt(p.net), 0n);
  }

  open(reason: string, detail: string | null = null): void {
    if (!this.s.open) {
      this.s.open = true;
      this.s.reason = reason;
      this.s.detail = detail;
      this.s.openedAt = new Date(this.now()).toISOString();
    }
    this.save();
  }

  /** Operator action: close the breaker and clear failure counters / pending tx list. PnL history is kept. */
  resume(): void {
    this.s = { ...this.s, open: false, reason: null, detail: null, openedAt: null, consecutiveFailed: 0, pendingTx: [] };
    this.save();
  }

  /** Update counters from a finished cycle and open the breaker if any rule trips. */
  record(r: CycleResult): void {
    if (r.reasonCode === "CIRCUIT_BREAKER_OPEN") return;
    const at = new Date(this.now()).toISOString();

    const net = r.execution?.actual?.net;
    if (net !== undefined && net !== null) this.s.pnl.push({ at, net: net.toString() });
    const cutoff = this.now() - DAY_MS;
    this.s.pnl = this.s.pnl.filter((p) => Date.parse(p.at) >= cutoff);

    if (r.outcome === "EXECUTED") this.s.consecutiveFailed = 0;
    if (r.outcome === "FAILED" && EXECUTION_FAILURE_CODES.has(r.reasonCode)) this.s.consecutiveFailed++;

    const legs = r.execution?.legs ?? [];
    if (r.outcome === "PARTIAL") {
      const detail = legs.map((l) => `${l.side}#${l.attempt}@${l.chainId}:${l.status}`).join(", ");
      this.open("UNRESOLVED_PARTIAL", detail);
    }
    if (r.reasonCode === "LEG_TIMEOUT_UNRESOLVED") {
      for (const l of legs) {
        if (l.status === "TIMEOUT" && l.txHash) this.s.pendingTx.push({ chainId: l.chainId, hash: l.txHash, since: at });
      }
      this.open("LEG_TIMEOUT_UNRESOLVED", this.s.pendingTx.map((p) => `${p.chainId}:${p.hash}`).join(", "));
    }
    if (this.s.consecutiveFailed >= this.policy.maxConsecutiveFailed) {
      this.open("CONSECUTIVE_FAILURES", `${this.s.consecutiveFailed} consecutive execution failures`);
    }
    const daily = this.dailyNet();
    if (daily < -this.policy.maxDailyLoss) {
      this.open("DAILY_LOSS_LIMIT", `24h realized net ${fmtQuote(daily)} below -${fmtQuote(this.policy.maxDailyLoss)}`);
    }
    // Every market's latest view: the traded one after the trade, the others from the cycle's snapshot.
    const post = r.postSnapshot;
    const markets = r.snapshots.length > 0 ? r.snapshots : r.snapshot ? [r.snapshot] : [];
    for (const m of markets.map((s) => (post && s.ticker === post.ticker ? post : s))) {
      for (const v of m.venues) {
        const stockValue = stockToQuote(v.bot.stock, v.oracle.stockPriceE8);
        if (v.bot.quote < this.policy.minInventoryQuote || stockValue < this.policy.minInventoryStockValue) {
          this.open("LOW_INVENTORY", `${v.name}: ${fmtQuote(v.bot.quote)}, ${fmtStock(v.bot.stock, m.stockSymbol)} (${fmtQuote(stockValue)})`);
        }
      }
    }
    this.save();
  }

  private save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify(this.s, null, 2) + "\n");
  }
}
