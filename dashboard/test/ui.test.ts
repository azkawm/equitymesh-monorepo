import { afterEach, describe, expect, it, vi } from "vitest";
import { ticksFor } from "../components/charts/axis";
import { api, ApiError, apiBase } from "../lib/api/client";
import type { CycleSummary, Health, IndexerStatus, MarketLatest, OracleLatest, Status } from "../lib/api/types";
import { needsAttention } from "../lib/attention";
import { cycleHeading, cycleTabTitle } from "../lib/cycle-title";
import { ago, bps, units, usdt } from "../lib/format";

const NOW = Date.parse("2026-12-05T12:00:00.000Z");

const health = (alive: boolean): Health => ({
  ok: true,
  bot: { alive, lastCycleAt: "2026-12-05T11:50:00.000Z", lastCycleAgeSec: alive ? 9 : 600, staleAfterSec: 120, breakerOpen: false },
});
const status = (breakerOpen: boolean) => ({ breakerOpen, lastCycle: { cycleId: "last" } }) as unknown as Status;
const indexer = (alive: boolean): IndexerStatus => ({
  ok: alive,
  staleAfterSec: 120,
  chains: [{ chainId: 1301, name: "Unichain Sepolia", indexedBlock: 1, safeHeadBlock: 1, lagBlocks: 0, updatedAt: "2026-12-05T11:30:00.000Z", alive, streams: [] }],
});
const market = (priceError: string | null) =>
  ({ ticker: "NVDA", cycleId: "c1", updatedAt: "", view: { priceError, errors: [] } }) as unknown as MarketLatest;
const partial = (startedAt: string) => ({ cycleId: "p1", ticker: "NVDA", startedAt }) as unknown as CycleSummary;

describe("format", () => {
  it("formats raw units with integer math", () => {
    expect(units("33289738", 6)).toBe("33.28");
    expect(units("555555555555555555555", 18, 4)).toBe("555.5555");
    expect(usdt("10232675", true)).toBe("+10.23 mUSDT");
    expect(usdt("-1500000", true)).toBe("−1.50 mUSDT");
    expect(bps(408)).toBe("4.08%");
    expect(ago(9)).toBe("9s ago");
    expect(ago(600)).toBe("10m ago");
  });
});

describe("needsAttention", () => {
  const quiet = { health: health(true), status: status(false), indexer: indexer(true), markets: [market(null)], partial: null, now: NOW };

  it("is empty when everything is healthy", () => {
    expect(needsAttention(quiet)).toEqual([]);
  });

  it("flags each condition only when the data says so", () => {
    expect(needsAttention({ ...quiet, health: health(false) }).map((a) => a.title)).toEqual(["The bot has stopped producing cycles"]);
    expect(needsAttention({ ...quiet, status: status(true) })[0]).toMatchObject({ title: "Circuit breaker open", level: "danger", cycleId: "last" });
    expect(needsAttention({ ...quiet, indexer: indexer(false) })[0].title).toBe("Indexer stalled on Unichain Sepolia");
    expect(needsAttention({ ...quiet, markets: [market("timeout")] })[0].title).toBe("No reference price for NVDA");
  });

  it("groups one venue failing for several stocks into a single item", () => {
    const failing = (ticker: string) =>
      ({ ticker, cycleId: "c1", updatedAt: "", view: { priceError: null, errors: [{ chainId: 11155111, name: "Sepolia", message: "HTTP request failed." }] } }) as unknown as MarketLatest;
    const items = needsAttention({ ...quiet, markets: [failing("AAPL"), failing("NVDA")] });
    expect(items).toHaveLength(1);
    expect(items[0].title).toBe("Bot can't reach Sepolia");
    expect(items[0].detail).toContain("fail (HTTP request failed), so it leaves Sepolia out and compares only the other venues for AAPL, NVDA.");
    // no indexer data for Sepolia here: do not claim the chain is fine
    expect(items[0].detail).not.toContain("indexer");
    const indexed = { ...indexer(true), chains: [{ ...indexer(true).chains[0], chainId: 11155111, name: "Sepolia" }] };
    expect(needsAttention({ ...quiet, indexer: indexed, markets: [failing("NVDA")] })[0].detail).toContain("The chain itself is fine: the indexer still reads it");
  });

  it("reports a stale price oracle once per chain, with its freshest update", () => {
    const o = (chainId: number, chainName: string, ticker: string, ageSec: number) => ({ chainId, chainName, ticker, ageSec, stale: ageSec > 3600 });
    const oracles = {
      kind: "feed",
      staleAfterSec: 3600,
      items: [o(84532, "Base Sepolia", "NVDA", 240), o(11155111, "Sepolia", "AAPL", 29_000), o(11155111, "Sepolia", "NVDA", 28_800)],
    } as unknown as OracleLatest;
    const items = needsAttention({ ...quiet, oracles });
    expect(items.map((a) => a.title)).toEqual(["Price oracle stale on Sepolia"]);
    expect(items[0].detail).toContain("8h ago for AAPL, NVDA, past the 60 min limit");
  });

  it("only reports a partial fill from the last 24 hours", () => {
    expect(needsAttention({ ...quiet, partial: partial("2026-12-05T09:00:00.000Z") })[0].cycleId).toBe("p1");
    expect(needsAttention({ ...quiet, partial: partial("2026-12-03T09:00:00.000Z") })).toEqual([]);
  });

  it("skips sources that failed to load instead of guessing", () => {
    expect(needsAttention({ health: null, status: null, indexer: null, markets: null, partial: null, now: NOW })).toEqual([]);
  });
});

describe("api client", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.EQUITYMESH_API_URL;
  });

  it("defaults to this app and honours EQUITYMESH_API_URL", () => {
    expect(apiBase()).toBe("http://127.0.0.1:3001");
    process.env.EQUITYMESH_API_URL = "https://api.example/";
    expect(apiBase()).toBe("https://api.example");
  });

  it("builds query strings without empty params and surfaces API errors", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify({ error: "upper-case ticker, e.g. NVDA" }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.cycles({ ticker: "nvda", outcome: undefined, limit: 5 })).rejects.toMatchObject({ status: 400, message: "upper-case ticker, e.g. NVDA" });
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:3001/api/cycles?ticker=nvda&limit=5");
  });

  it("returns null for an unknown cycle and an ApiError when unreachable", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "cycle not found" }), { status: 404 })));
    expect(await api.cycle("nope")).toBeNull();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );
    await expect(api.health()).rejects.toBeInstanceOf(ApiError);
  });
});

describe("axis", () => {
  it("picks round ticks for the window", () => {
    const from = Date.parse("2026-12-05T10:00:00Z");
    expect(ticksFor([from, from + 3_600_000]).map((t) => new Date(t).toISOString().slice(11, 16))).toEqual(["10:00", "10:15", "10:30", "10:45", "11:00"]);
    expect(ticksFor([from, from + 86_400_000])).toHaveLength(4);
  });
});

describe("cycle names", () => {
  it("names a cycle by when it ran", () => {
    expect(cycleHeading("2026-12-05T13:31:17.771Z")).toBe("Dec 5, 2026 · 13:31:17 UTC");
    expect(cycleTabTitle("2026-12-04T18:21:39.188Z")).toBe("Cycle Dec 4 18:21:39 UTC");
  });
});
