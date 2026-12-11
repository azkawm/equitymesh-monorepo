import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync } from "node:fs";
import path from "node:path";
import type { StrategyContext } from "../strategy/types";
import type { CycleRecord } from "./cycleRecord";

/** Append one record as a single line (append-only, UTF-8). */
export function appendRecord(file: string, record: CycleRecord): void {
  mkdirSync(path.dirname(file), { recursive: true });
  appendFileSync(file, JSON.stringify(record) + "\n", "utf8");
}

const TAIL_CHUNK_BYTES = 256 * 1024;

/**
 * The last `n` non-empty lines of a file, reading only its end (the log grows without bound,
 * so reading it whole every cycle once outgrew the container's memory). The window doubles
 * until it holds `n` complete lines or covers the whole file.
 */
export function readLastLines(file: string, n: number, chunkBytes = TAIL_CHUNK_BYTES): string[] {
  if (!existsSync(file) || n <= 0) return [];
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    for (let window = Math.min(chunkBytes, size); ; window = Math.min(window * 2, size)) {
      const buf = Buffer.alloc(window);
      readSync(fd, buf, 0, window, size - window);
      const lines = buf.toString("utf8").split("\n");
      if (window < size) lines.shift(); // the first line may start before the window
      const full = lines.filter((l) => l.trim().length > 0);
      if (full.length >= n || window === size) return full.slice(-n);
    }
  } finally {
    closeSync(fd);
  }
}

/** Last `n` parseable records (corrupt or partial lines are skipped). */
export function readRecentRecords(file: string, n: number): CycleRecord[] {
  const lines = readLastLines(file, n);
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
