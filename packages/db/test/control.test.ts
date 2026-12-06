import { beforeEach, describe, expect, it } from "vitest";
import {
  applyControl,
  ControlError,
  controlLog,
  lastApplied,
  MAX_MIN_GAP_BPS,
  MAX_MIN_NET_PROFIT,
  openDb,
  readControl,
  recordApplied,
  resolveControl,
  schemaVersion,
  SCHEMA_VERSION,
  type ControlSettings,
  type Db,
} from "../src";

const SCOPE = { chainIds: [84532, 1301, 11155111], tickers: ["NVDA", "ZM"] };
const T0 = Date.parse("2026-12-06T10:00:00.000Z");
const me = { actor: "test", now: T0 };

let db: Db;
beforeEach(async () => {
  db = await openDb({ url: ":memory:" });
});

const fails = (p: Promise<unknown>, re: RegExp) => expect(p).rejects.toThrow(re);

describe("control: commands", () => {
  it("starts empty and does not bump the schema version (an older build must still open the database)", async () => {
    expect(await readControl(db, T0)).toEqual({ minNetProfit: { global: null, perStock: {} }, minGapBps: { global: null, perStock: {} }, pausedChains: [], focus: null });
    expect(await schemaVersion(db)).toBe(SCHEMA_VERSION);
  });

  it("sets the minimum net profit globally and per stock, within the cap", async () => {
    await applyControl(db, { action: "set_min_net_profit", value: "3" }, SCOPE, { ...me, reason: "gas is up" });
    const s = await applyControl(db, { action: "set_min_net_profit", value: "7.5", ticker: "ZM" }, SCOPE, me);
    expect(s.minNetProfit.global).toMatchObject({ value: "3", expiresAt: null, actor: "test", reason: "gas is up" });
    expect(s.minNetProfit.perStock.ZM!.value).toBe("7.5");

    await fails(applyControl(db, { action: "set_min_net_profit", value: String(MAX_MIN_NET_PROFIT + 1) }, SCOPE, me), /at most 50/);
    await fails(applyControl(db, { action: "set_min_net_profit", value: "-1" }, SCOPE, me), /plain number/);
    await fails(applyControl(db, { action: "set_min_net_profit", value: "abc" }, SCOPE, me), /plain number/);
    await fails(applyControl(db, { action: "set_min_net_profit", value: "3", ticker: "TSLA" }, SCOPE, me), /unknown stock/);
    await fails(applyControl(db, { action: "set_min_net_profit", value: "3" }, SCOPE, { actor: " " }), /actor is required/);
  });

  it("sets the minimum gap globally and per stock, in whole basis points up to 5%", async () => {
    await applyControl(db, { action: "set_min_gap", bps: 100 }, SCOPE, me);
    const s = await applyControl(db, { action: "set_min_gap", bps: 250, ticker: "ZM", ttlSec: 3600 }, SCOPE, me);
    expect(s.minGapBps.global!.value).toBe("100");
    expect(s.minGapBps.perStock.ZM).toMatchObject({ value: "250", expiresAt: "2026-12-06T11:00:00.000Z" });

    await fails(applyControl(db, { action: "set_min_gap", bps: MAX_MIN_GAP_BPS + 1 }, SCOPE, me), /at most 500/);
    await fails(applyControl(db, { action: "set_min_gap", bps: 1.5 }, SCOPE, me), /whole number/);
    await fails(applyControl(db, { action: "set_min_gap", bps: -1 }, SCOPE, me), /whole number/);
    await fails(applyControl(db, { action: "set_min_gap", bps: 100, ticker: "TSLA" }, SCOPE, me), /unknown stock/);

    expect((await applyControl(db, { action: "clear_min_gap", ticker: "ZM" }, SCOPE, me)).minGapBps.perStock).toEqual({});
    expect((await applyControl(db, { action: "reset" }, SCOPE, me)).minGapBps.global).toBeNull();
    expect((await controlLog(db)).map((l) => l.action)).toEqual(["reset", "clear_min_gap", "set_min_gap", "set_min_gap"]);
  });

  it("pauses a chain for 24 h by default, and never below two active chains", async () => {
    const s = await applyControl(db, { action: "pause_chain", chainId: 1301 }, SCOPE, { ...me, reason: "RPC failing" });
    expect(s.pausedChains).toMatchObject([{ chainId: 1301, expiresAt: "2026-12-07T10:00:00.000Z", reason: "RPC failing" }]);

    await fails(applyControl(db, { action: "pause_chain", chainId: 84532 }, SCOPE, me), /fewer than 2 chains/);
    await fails(applyControl(db, { action: "pause_chain", chainId: 999 }, SCOPE, me), /unknown chain/);
    await fails(applyControl(db, { action: "pause_chain", chainId: 1301, ttlSec: 30 }, SCOPE, me), /ttlSec/);
    await fails(applyControl(db, { action: "pause_chain", chainId: 1301, ttlSec: 8 * 86_400 }, SCOPE, me), /ttlSec/);
    await expect(applyControl(db, { action: "pause_chain", chainId: 999 }, SCOPE, me)).rejects.toBeInstanceOf(ControlError);

    expect((await applyControl(db, { action: "resume_chain", chainId: 1301 }, SCOPE, me)).pausedChains).toEqual([]);
  });

  it("a pause expires by itself", async () => {
    await applyControl(db, { action: "pause_chain", chainId: 1301, ttlSec: 3600 }, SCOPE, me);
    expect((await readControl(db, T0 + 3_599_000)).pausedChains).toHaveLength(1);
    expect((await readControl(db, T0 + 3_601_000)).pausedChains).toEqual([]);
  });

  it("focus needs two known chains that are not paused", async () => {
    await fails(applyControl(db, { action: "focus_chains", chainIds: [84532] }, SCOPE, me), /at least 2/);
    await fails(applyControl(db, { action: "focus_chains", chainIds: [84532, 5] }, SCOPE, me), /unknown chain/);
    await applyControl(db, { action: "pause_chain", chainId: 1301 }, SCOPE, me);
    await fails(applyControl(db, { action: "focus_chains", chainIds: [84532, 1301] }, SCOPE, me), /resume a chain first/);
    const s = await applyControl(db, { action: "focus_chains", chainIds: [84532, 11155111, 84532] }, SCOPE, me);
    expect(s.focus).toMatchObject({ value: [84532, 11155111], expiresAt: "2026-12-07T10:00:00.000Z" });
    expect((await applyControl(db, { action: "clear_focus" }, SCOPE, me)).focus).toBeNull();
  });

  it("logs every change with old and new value, and reset clears everything", async () => {
    await applyControl(db, { action: "set_min_net_profit", value: "3" }, SCOPE, { ...me, actor: "chat-ai", reason: "first" });
    await applyControl(db, { action: "set_min_net_profit", value: "5" }, SCOPE, { ...me, actor: "chat-ai", now: T0 + 1000 });
    await applyControl(db, { action: "pause_chain", chainId: 1301 }, SCOPE, { ...me, now: T0 + 2000 });
    const s = await applyControl(db, { action: "reset" }, SCOPE, { ...me, now: T0 + 3000 });
    expect(s).toEqual({ minNetProfit: { global: null, perStock: {} }, minGapBps: { global: null, perStock: {} }, pausedChains: [], focus: null });

    const log = await controlLog(db);
    expect(log.map((l) => [l.action, l.key, l.oldValue, l.newValue])).toEqual([
      ["reset", "pause:1301", "1", null],
      ["reset", "min_net_profit", "5", null],
      ["pause_chain", "pause:1301", null, "1"],
      ["set_min_net_profit", "min_net_profit", "3", "5"],
      ["set_min_net_profit", "min_net_profit", null, "3"],
    ]);
    expect(log.at(-1)).toMatchObject({ actor: "chat-ai", reason: "first" });
    // clearing something that is not set changes nothing and logs nothing
    await applyControl(db, { action: "clear_focus" }, SCOPE, me);
    expect(await controlLog(db)).toHaveLength(5);
  });
});

describe("control: what the bot applies", () => {
  const settings = (over: Partial<ControlSettings>): ControlSettings => ({ minNetProfit: { global: null, perStock: {} }, minGapBps: { global: null, perStock: {} }, pausedChains: [], focus: null, ...over });
  const entry = <T,>(value: T) => ({ value, expiresAt: null, updatedAt: "", actor: "t", reason: null });

  it("no settings: everything active, the bot's own threshold", () => {
    expect(resolveControl(null, SCOPE, "1")).toEqual({
      activeChainIds: SCOPE.chainIds,
      skippedChains: [],
      minNetProfit: { NVDA: "1", ZM: "1" },
      minGapBps: { NVDA: 0, ZM: 0 },
      ignored: [],
    });
  });

  it("applies a minimum gap per stock over the global one, and ignores a bad stored value", () => {
    const eff = resolveControl(settings({ minGapBps: { global: entry("100"), perStock: { ZM: entry("250") } } }), SCOPE, "1");
    expect(eff.minGapBps).toEqual({ NVDA: 100, ZM: 250 });
    const bad = resolveControl(settings({ minGapBps: { global: entry("900"), perStock: {} } }), SCOPE, "1");
    expect(bad.minGapBps).toEqual({ NVDA: 0, ZM: 0 });
    expect(bad.ignored[0]).toMatch(/min gap "900" bps/);
  });

  it("a threshold only ever makes the bot stricter; per stock beats global", () => {
    const eff = resolveControl(settings({ minNetProfit: { global: entry("3"), perStock: { ZM: entry("0.5") } } }), SCOPE, "1");
    expect(eff.minNetProfit).toEqual({ NVDA: "3", ZM: "1" }); // 0.5 is below the bot's own 1: no effect
    const bad = resolveControl(settings({ minNetProfit: { global: entry("5000"), perStock: {} } }), SCOPE, "1");
    expect(bad.minNetProfit).toEqual({ NVDA: "1", ZM: "1" });
    expect(bad.ignored).toHaveLength(2);
  });

  it("leaves out paused chains and chains outside the focus", () => {
    const eff = resolveControl(settings({ pausedChains: [{ ...entry(true as const), chainId: 1301 }] }), SCOPE, "1");
    expect(eff.activeChainIds).toEqual([84532, 11155111]);
    expect(eff.skippedChains).toEqual([{ chainId: 1301, why: "paused" }]);
    const focus = resolveControl(settings({ focus: entry([84532, 1301]) }), SCOPE, "1");
    expect(focus.skippedChains).toEqual([{ chainId: 11155111, why: "not in focus" }]);
  });

  it("ignores a pause / focus that would leave fewer than two chains (e.g. written before a chain was removed)", () => {
    const eff = resolveControl(settings({ pausedChains: [{ ...entry(true as const), chainId: 1301 }, { ...entry(true as const), chainId: 84532 }] }), SCOPE, "1");
    expect(eff.activeChainIds).toEqual(SCOPE.chainIds);
    expect(eff.skippedChains).toEqual([]);
    expect(eff.ignored[0]).toMatch(/would leave 1 chain/);
    expect(resolveControl(settings({ focus: entry([84532, 777]) }), SCOPE, "1").ignored[0]).toMatch(/focus ignored/);
  });

  it("stores what the bot applied, with its scope", async () => {
    expect(await lastApplied(db)).toBeNull();
    const effective = resolveControl(null, SCOPE, "1");
    await recordApplied(db, { effective, scope: SCOPE, defaultMinNetProfit: "1" }, T0);
    await recordApplied(db, { effective, scope: SCOPE, defaultMinNetProfit: "1" }, T0 + 15_000);
    expect(await lastApplied(db)).toEqual({ at: "2026-12-06T10:00:15.000Z", effective, scope: SCOPE, defaultMinNetProfit: "1" });
  });
});
