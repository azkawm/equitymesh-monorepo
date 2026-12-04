// The only module screens read data from. Today it serves the mock fixtures.
// TODO(integration): read bot/logs/cycles.jsonl (one JSON record per line, append-only)
// on the server, validate schemaVersion === 3, and return the same shapes. Screens
// should not need to change.
import { MOCK_CYCLES } from "../mock/fixtures";
import type { CycleRecord, Outcome } from "../types/cycle-record";

export const DATA_SOURCE = { kind: "mock" as const, label: "Mock data", detail: "Not connected to the bot. Records are hand-built samples in the v3 log shape." };

export type CycleFilter = { outcome?: Outcome; ticker?: string; mode?: CycleRecord["mode"] };

/** Newest first. */
export async function listCycles(filter: CycleFilter = {}): Promise<CycleRecord[]> {
  return [...MOCK_CYCLES]
    .reverse()
    .filter((c) => (!filter.outcome || c.outcome === filter.outcome) && (!filter.ticker || c.ticker === filter.ticker) && (!filter.mode || c.mode === filter.mode));
}

export async function getCycle(cycleId: string): Promise<CycleRecord | null> {
  return MOCK_CYCLES.find((c) => c.cycleId === cycleId) ?? null;
}

export async function latestCycle(): Promise<CycleRecord | null> {
  return MOCK_CYCLES.at(-1) ?? null;
}

export type GapEvent = "EXECUTED" | "SIMULATED" | "REJECTED" | "PARTIAL";
const GAP_EVENTS: readonly string[] = ["EXECUTED", "SIMULATED", "REJECTED", "PARTIAL"];
export type GapPoint = { t: number; gapBps: number | null; cycleId: string; event: GapEvent | null };
export type GapSeries = { ticker: string; points: GapPoint[] };

/** Every cycle's gap per stock (markets[].gapBps), oldest first; events mark the cycles that acted on that stock. */
export async function gapHistory(): Promise<GapSeries[]> {
  const byTicker = new Map<string, GapPoint[]>();
  for (const c of MOCK_CYCLES) {
    for (const m of c.markets) {
      const acted = c.ticker === m.ticker && GAP_EVENTS.includes(c.outcome);
      const pts = byTicker.get(m.ticker) ?? [];
      pts.push({ t: Date.parse(c.startedAt), gapBps: m.gapBps, cycleId: c.cycleId, event: acted ? (c.outcome as GapEvent) : null });
      byTicker.set(m.ticker, pts);
    }
  }
  return [...byTicker.entries()].map(([ticker, points]) => ({ ticker, points })).sort((a, b) => a.ticker.localeCompare(b.ticker));
}

/** Most recent full market snapshot per ticker (for the Markets screen). */
export async function latestMarkets(): Promise<NonNullable<CycleRecord["market"]>[]> {
  const seen = new Map<string, NonNullable<CycleRecord["market"]>>();
  for (const c of [...MOCK_CYCLES].reverse()) {
    if (c.market && !seen.has(c.market.ticker)) seen.set(c.market.ticker, c.market);
  }
  return [...seen.values()].sort((a, b) => a.ticker.localeCompare(b.ticker));
}
