import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { StrategyContext } from "../strategy/types";
import type { CycleRecord } from "./cycleRecord";

/** Append one record as a single line (append-only, UTF-8). */
export function appendRecord(file: string, record: CycleRecord): void {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(record) + "\n", "utf8");
}

/** Last `n` parseable records (corrupt or partial lines are skipped). */
export function readRecentRecords(file: string, n: number): CycleRecord[] {
  if (!existsSync(file) || n <= 0) return [];
  const lines = readFileSync(file, "utf8").split("\n").filter((l) => l.trim().length > 0);
  const out: CycleRecord[] = [];
  for (const line of lines.slice(-n)) {
    try {
      out.push(JSON.parse(line) as CycleRecord);
    } catch {
      // skip a partially written last line
    }
  }
  return out;
}

/** Compact summaries for StrategyContext.recentCycles. */
export function toRecentCycles(records: CycleRecord[]): StrategyContext["recentCycles"] {
  return records.map((r) => ({ startedAt: r.startedAt, outcome: r.outcome, reasonCode: r.reasonCode, gapBps: r.market?.gapBps ?? null }));
}
