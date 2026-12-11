import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readLastLines } from "../src/log/jsonl";

const tmp = (name: string) => path.join(mkdtempSync(path.join(os.tmpdir(), "em-jsonl-")), name);

describe("readLastLines", () => {
  it("returns the last n lines of a file far larger than the read window", () => {
    const file = tmp("big.jsonl");
    const pad = "x".repeat(500);
    writeFileSync(file, Array.from({ length: 5_000 }, (_, i) => JSON.stringify({ i, pad })).join("\n") + "\n");
    const lines = readLastLines(file, 10, 4_096); // ~2.5 MB file, 4 KB window that has to grow
    expect(lines.map((l) => (JSON.parse(l) as { i: number }).i)).toEqual([4990, 4991, 4992, 4993, 4994, 4995, 4996, 4997, 4998, 4999]);
  });

  it("never returns a line cut by the window", () => {
    const file = tmp("cut.jsonl");
    writeFileSync(file, `${"a".repeat(100)}\n${"b".repeat(100)}\nccc\n`);
    // a 50-byte window starts inside the "b" line: it must be dropped, then the window grows
    expect(readLastLines(file, 2, 50)).toEqual(["b".repeat(100), "ccc"]);
    expect(readLastLines(file, 1, 50)).toEqual(["ccc"]);
  });

  it("returns what there is for short, empty and missing files", () => {
    const file = tmp("short.jsonl");
    writeFileSync(file, "one\n\ntwo");
    expect(readLastLines(file, 10)).toEqual(["one", "two"]);
    const empty = tmp("empty.jsonl");
    writeFileSync(empty, "");
    expect(readLastLines(empty, 3)).toEqual([]);
    expect(readLastLines(tmp("missing.jsonl"), 3)).toEqual([]);
    appendFileSync(empty, "\n\n");
    expect(readLastLines(empty, 3)).toEqual([]);
  });
});
