/* eslint-disable @typescript-eslint/no-explicit-any -- assertions on loose API JSON responses */
import { openDb, recordApplied, resolveControl } from "@equitymesh/db";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { GET, POST } from "../app/api/control/route";
import { resetDbForTests } from "../lib/server/db";

const TOKEN = "test-control-token-0123456789";
const SCOPE = { chainIds: [84532, 1301, 11155111], tickers: ["NVDA", "ZM"] };
const body = async (r: Response) => ({ status: r.status, json: (await r.json()) as Record<string, any> });
const post = (payload: unknown, token: string | null = TOKEN) =>
  POST(
    new Request("http://localhost/api/control", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: typeof payload === "string" ? payload : JSON.stringify(payload),
    }),
  ).then(body);
const get = () => GET(new Request("http://localhost/api/control")).then(body);

let dbUrl = "";
beforeAll(() => {
  dbUrl = pathToFileURL(path.join(mkdtempSync(path.join(os.tmpdir(), "em-control-")), "web.db")).href;
  process.env.DATABASE_URL = dbUrl;
  resetDbForTests();
});
afterEach(() => {
  delete process.env.CONTROL_TOKEN;
});

describe("control API", () => {
  it("is readable by anyone, and closed for changes until a token is configured", async () => {
    const r = await get();
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ writable: false, applied: null, log: [], limits: { maxMinNetProfit: 50, maxMinGapBps: 500, minActiveChains: 2 } });
    expect((await post({ actor: "me", action: "reset" })).status).toBe(503);

    process.env.CONTROL_TOKEN = "short";
    expect((await post({ actor: "me", action: "reset" }, "short")).status).toBe(503); // too short to count as a token
  });

  it("needs the right token, and a bot that has reported what it trades", async () => {
    process.env.CONTROL_TOKEN = TOKEN;
    expect((await post({ actor: "me", action: "reset" }, null)).status).toBe(401);
    expect((await post({ actor: "me", action: "reset" }, "wrong-token-wrong-token-12345")).status).toBe(401);
    const early = await post({ actor: "me", action: "pause_chain", chainId: 1301 });
    expect(early.status).toBe(503);
    expect(early.json.error).toMatch(/has not reported/);
  });

  it("applies commands within the limits, logs them, and reports what the bot applied", async () => {
    process.env.CONTROL_TOKEN = TOKEN;
    const db = await openDb({ url: dbUrl });
    await recordApplied(db, { effective: resolveControl(null, SCOPE, "1"), scope: SCOPE, defaultMinNetProfit: "1" });
    db.close();

    const set = await post({ actor: "chat-ai", reason: "gas is up", action: "set_min_net_profit", value: "3", ticker: "ZM" });
    expect(set.status).toBe(200);
    expect(set.json.settings.minNetProfit.perStock.ZM).toMatchObject({ value: "3", actor: "chat-ai", reason: "gas is up" });
    expect(set.json.applied.chains.map((c: any) => c.name)).toEqual(["Base Sepolia", "Unichain Sepolia", "Sepolia"]);

    expect((await post({ actor: "chat-ai", action: "pause_chain", chainId: 1301 })).json.settings.pausedChains[0]).toMatchObject({ chainId: 1301 });

    // limits -> 422 with the reason; malformed input -> 400
    const tooFew = await post({ actor: "chat-ai", action: "pause_chain", chainId: 84532 });
    expect(tooFew.status).toBe(422);
    expect(tooFew.json.error).toMatch(/fewer than 2 chains/);
    expect((await post({ actor: "chat-ai", action: "set_min_net_profit", value: "5000" })).status).toBe(422);
    expect((await post({ actor: "chat-ai", action: "set_min_gap", bps: 900 })).json.error).toMatch(/at most 500/);
    expect((await post({ actor: "chat-ai", action: "set_min_gap", bps: "150" })).status).toBe(400); // bps is a number
    expect((await post({ actor: "chat-ai", action: "focus_chains", chainIds: [84532] })).status).toBe(422);
    expect((await post({ action: "reset" })).status).toBe(400); // no actor
    expect((await post({ actor: "x", action: "sell_everything" })).status).toBe(400);
    expect((await post("not json")).status).toBe(400);

    const now = await get();
    expect(now.json.writable).toBe(true);
    expect(now.json.log.map((l: any) => [l.actor, l.action, l.key])).toEqual([
      ["chat-ai", "pause_chain", "pause:1301"],
      ["chat-ai", "set_min_net_profit", "min_net_profit:ZM"],
    ]);

    const reset = await post({ actor: "me", action: "reset" });
    expect(reset.json.settings).toEqual({ minNetProfit: { global: null, perStock: {} }, minGapBps: { global: null, perStock: {} }, pausedChains: [], focus: null });
  });
});
