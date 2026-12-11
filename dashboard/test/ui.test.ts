import { afterEach, describe, expect, it, vi } from "vitest";
import { ticksFor } from "../components/charts/axis";
import { api, ApiError, apiBase } from "../lib/api/client";
import type { CycleSummary, Health, IndexerStatus, MarketLatest, OracleLatest, Status, TradeItem } from "../lib/api/types";
import { needsAttention } from "../lib/attention";
import { cycleHeading, cycleTabTitle } from "../lib/cycle-title";
import { ago, bps, rate, units, usdt } from "../lib/format";
import { buildMeshStocks, buildTape, lanePercent, MESH_RANGE_BPS, meshRange, type MeshStock } from "../lib/mesh";
import { parseAgentLabels, parseStatus } from "../lib/server/ens";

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
    expect(rate(0.9952153110047847)).toBe("99.5%"); // one failure in 208 must not read as 100%
    expect(rate(0.9999)).toBe("99.9%");
    expect(rate(1)).toBe("100%");
    expect(rate(null)).toBe("n/a");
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
    expect(apiBase()).toBe("http://127.0.0.1:3001/app");
    process.env.EQUITYMESH_API_URL = "https://api.example/";
    expect(apiBase()).toBe("https://api.example");
  });

  it("builds query strings without empty params and surfaces API errors", async () => {
    const fetchMock = vi.fn<(url: string) => Promise<Response>>(async () => new Response(JSON.stringify({ error: "upper-case ticker, e.g. NVDA" }), { status: 400 }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(api.cycles({ ticker: "nvda", outcome: undefined, limit: 5 })).rejects.toMatchObject({ status: 400, message: "upper-case ticker, e.g. NVDA" });
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:3001/app/api/cycles?ticker=nvda&limit=5");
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

describe("mesh hero data", () => {
  const venue = (chainId: number, name: string, midPriceE8: string, deviationBps: number | null) => ({
    chainId,
    name,
    blockNumber: 1,
    poolId: "0x00",
    midPriceE8,
    deviationBps,
    paused: false,
    lpFee: 3000,
    liquidity: "1",
    maxQuotePerSwap: "0",
    maxStockPerSwap: "0",
    gasPriceWei: "0",
    bot: { quote: "0", stock: "0", eth: "0" },
  });
  const market = {
    ticker: "ZM",
    updatedAt: "2026-12-05T16:40:00.000Z",
    cycleId: "c1",
    view: {
      ticker: "ZM",
      stockSymbol: "mZM",
      takenAt: "2026-12-05T16:40:00.000Z",
      gapBps: 391,
      cheapestChainId: 1301,
      richestChainId: 84532,
      priceError: null,
      reference: { stockPriceE8: "8000000000", ethPriceE8: "300000000000", updatedAt: "2026-12-05T16:39:50.000Z", ageSec: 10, source: "api", provider: "simulation" },
      venues: [venue(84532, "Base Sepolia", "8312000000", 390), venue(1301, "Unichain Sepolia", "7999000000", -1)],
      errors: [{ chainId: 11155111, name: "Sepolia", message: "HTTP request failed." }],
    },
  } as unknown as MarketLatest;
  const trade = (over: Record<string, unknown>) =>
    ({ cycleId: "t1", ticker: "ZM", outcome: "EXECUTED", mode: "LIVE", buyChainId: 1301, sellChainId: 84532, actualNet: "3210000", estimatedNet: "3000000", startedAt: "2026-12-05T16:40:05.000Z", legs: [], ...over }) as unknown as TradeItem;
  const now = Date.parse("2026-12-05T16:43:05.000Z");

  it("places a pool on the rail by its distance from the reference, clamped at +/-5%", () => {
    expect(lanePercent(0)).toBe(50);
    expect(lanePercent(250)).toBe(75);
    expect(lanePercent(-500)).toBe(0);
    expect(lanePercent(900)).toBe(100);
    expect(lanePercent(null)).toBe(50);
    expect(MESH_RANGE_BPS).toBe(500);
    expect(lanePercent(150, 300)).toBe(75);
  });

  it("fits the rail to the farthest pool of any stock, with room to spare, never past +/-5%", () => {
    const stock = (...devs: (number | null)[]) => ({ venues: devs.map((devBps) => ({ devBps })) }) as unknown as MeshStock;
    expect(meshRange([stock(40, -70)])).toBe(100);
    expect(meshRange([stock(40), stock(-290)])).toBe(500); // 2.9% is past 80% of 3%
    expect(meshRange([stock(-230, null)])).toBe(300);
    expect(meshRange([stock(900)])).toBe(500);
    expect(meshRange([])).toBe(100);
  });

  it("builds one stock with its venues, fee floor, unreadable chains and latest trade", () => {
    const [s] = buildMeshStocks([market], [trade({ cycleId: "other", ticker: "NVDA" }), trade({}), trade({ cycleId: "older" })], now);
    expect(s).toMatchObject({ ticker: "ZM", reference: 80, gapBps: 391, floorBps: 60, unreadable: ["Sepolia"] });
    expect(s!.venues.map((v) => [v.chainId, v.price, v.devBps])).toEqual([[84532, 83.12, 390], [1301, 79.99, -1]]);
    expect(s!.lastTrade).toEqual({ cycleId: "t1", buyChainId: 1301, sellChainId: 84532, buyName: "Unichain", sellName: "Base", net: 3.21, live: true, agoText: "3m ago" });
  });

  it("falls back to the estimate for a dry run and to no trade when there is none", () => {
    const [dry] = buildMeshStocks([market], [trade({ outcome: "SIMULATED", mode: "DRY_RUN", actualNet: null })], now);
    expect(dry!.lastTrade).toMatchObject({ net: 3, live: false });
    expect(buildMeshStocks([market], [trade({ outcome: "REJECTED", buyChainId: null, sellChainId: null })], now)[0]!.lastTrade).toBeNull();
  });

  it("words the activity tape by who traded", () => {
    const swap = (traderLabel: "bot" | "noise" | "other", side: "BUY" | "SELL") => ({
      chainId: 84532, chainName: "Base Sepolia", txHash: "0xabc", logIndex: 1, time: "2026-12-05T16:42:35.000Z", ticker: "ZM", side, traderLabel, quoteAmount: "9710400000", priceE8: "8312000000", explorerUrl: "https://x/tx/0xabc",
    });
    const [noise, bot, other] = buildTape([swap("noise", "BUY"), swap("bot", "SELL"), swap("other", "BUY")], now);
    expect(noise).toMatchObject({ text: "Noise pushed ZM up on Base", detail: "9,710 mUSDT · pool now 83.12", agoText: "30s ago", who: "noise" });
    expect(bot!.text).toBe("Bot sold ZM on Base");
    expect(other!.text).toBe("Someone bought ZM on Base");
    expect(buildTape([swap("noise", "SELL")], now)[0]!.text).toBe("Noise pushed ZM down on Base");
  });
});

describe("agents from ENS", () => {
  it("reads the fleet's agent list defensively", () => {
    expect(parseAgentLabels("bot, Assistant ,noise,feed,bot")).toEqual(["bot", "assistant", "noise", "feed"]);
    expect(parseAgentLabels("bot,../evil,a.b, ,x y")).toEqual(["bot"]);
    expect(parseAgentLabels(null)).toEqual([]);
  });

  it("parses the status an agent publishes, and ignores anything else", () => {
    const ok = JSON.stringify({ at: "2026-12-06T12:00:00.000Z", mode: "LIVE", chains: [84532, "x", 1301], lastOutcome: "EXECUTED", lastTrade: { at: "2026-12-06T11:59:00.000Z", ticker: "ZM", buyChainId: 1301, sellChainId: 84532, net: "3.21" }, realizedNet24h: "277.98", trades24h: 9 });
    expect(parseStatus(ok)).toMatchObject({ mode: "LIVE", chains: [84532, 1301], realizedNet24h: "277.98", trades24h: 9, lastTrade: { ticker: "ZM" } });
    expect(parseStatus("not json")).toBeNull();
    expect(parseStatus(JSON.stringify({ mode: "LIVE" }))).toBeNull(); // no timestamp, no chains
    expect(parseStatus(null)).toBeNull();
  });

  it("names the trader by its ENS name in the activity tape", () => {
    const swap = { chainId: 84532, chainName: "Base Sepolia", txHash: "0xabc", logIndex: 1, time: "2026-12-05T16:42:35.000Z", ticker: "ZM", side: "BUY" as const, trader: "0xD94C52bC2aBf91984b37A00C00cB77646edc47E0", traderLabel: "bot" as const, quoteAmount: "9710400000", priceE8: "8312000000", explorerUrl: null };
    const names = { "0xd94c52bc2abf91984b37a00c00cb77646edc47e0": "bot.equitymesh.eth" };
    expect(buildTape([swap], Date.parse("2026-12-05T16:43:05.000Z"), names)[0]!.text).toBe("bot.equitymesh.eth bought ZM on Base");
    expect(buildTape([swap], Date.parse("2026-12-05T16:43:05.000Z"))[0]!.text).toBe("Bot bought ZM on Base"); // ENS unreachable: the plain label
  });
});
