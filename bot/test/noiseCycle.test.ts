import { describe, expect, it } from "vitest";
import { runNoiseCycle, waitForBot, type CycleChain, type CycleDeps, type PushOutcome } from "../src/noise/cycle";

/** Fake clock + chains: records the order of pushes, gap reads and sleeps. */
function harness(opts: { outcomes: Record<string, PushOutcome[]>; gaps?: (number | null)[]; until?: Date | null }) {
  let clock = 0;
  const events: string[] = [];
  const gaps = [...(opts.gaps ?? [])];
  const chains: CycleChain[] = Object.entries(opts.outcomes).map(([name, list]) => ({
    name,
    tick: async () => {
      events.push(`push ${name}`);
      return list.shift() ?? { kind: "skipped" };
    },
  }));
  const deps: CycleDeps = {
    chains,
    gapBps: async (ticker) => {
      const g = gaps.length ? gaps.shift()! : 0;
      events.push(`gap ${ticker} ${g}`);
      return g;
    },
    settings: { minPauseSec: 180, maxPauseSec: 600, settleGapBps: 100, settleTimeoutSec: 600, settlePollSec: 20, skipRetrySec: 60 },
    sleep: async (ms) => {
      clock += ms;
      events.push(`sleep ${ms / 1000}`);
    },
    now: () => clock,
    log: () => {},
    rand: () => 0, // pause = minPauseSec
    isStopping: () => false,
    until: opts.until ?? null,
  };
  return { deps, events, clock: () => clock };
}

const sent = (ticker: string): PushOutcome => ({ kind: "sent", ticker });

describe("noise cycle", () => {
  it("takes turns: push, wait for the bot, pause, next chain", async () => {
    const h = harness({ outcomes: { Base: [sent("NVDA")], Unichain: [sent("ZM")], Sepolia: [sent("AAPL")] }, gaps: [400, 250, 60, 30, 80] });
    await runNoiseCycle(h.deps, 3);
    expect(h.events).toEqual([
      "push Base",
      "sleep 20", "gap NVDA 400",
      "sleep 20", "gap NVDA 250",
      "sleep 20", "gap NVDA 60", // closed by the bot: < 100 bps
      "sleep 180",
      "push Unichain",
      "sleep 20", "gap ZM 30",
      "sleep 180",
      "push Sepolia",
      "sleep 20", "gap AAPL 80",
    ]);
  });

  it("wraps around the chains", async () => {
    const h = harness({ outcomes: { A: [sent("X"), sent("X")], B: [sent("Y")] } });
    await runNoiseCycle(h.deps, 3);
    expect(h.events.filter((e) => e.startsWith("push"))).toEqual(["push A", "push B", "push A"]);
  });

  it("does not wait for the bot after a dry (simulated) or skipped push; a skip retries sooner", async () => {
    const h = harness({ outcomes: { A: [{ kind: "simulated", ticker: "X" }], B: [{ kind: "skipped" }], C: [{ kind: "skipped" }] } });
    await runNoiseCycle(h.deps, 3);
    expect(h.events).toEqual(["push A", "sleep 180", "push B", "sleep 60", "push C"]);
  });

  it("moves on after the timeout when the bot never closes the gap", async () => {
    const h = harness({ outcomes: { A: [sent("X")] }, gaps: Array(100).fill(420) });
    const closed = await waitForBot(h.deps, "X", "A");
    expect(closed).toBe(false);
    expect(h.clock()).toBe(600_000); // 30 polls x 20 s
  });

  it("keeps waiting while the gap cannot be read", async () => {
    const h = harness({ outcomes: {}, gaps: [null, null, 50] });
    expect(await waitForBot(h.deps, "X", "A")).toBe(true);
    expect(h.clock()).toBe(60_000);
  });

  it("stops at NOISE_UNTIL", async () => {
    const h = harness({ outcomes: { A: [sent("X"), sent("X"), sent("X")] }, gaps: [0, 0, 0], until: new Date(500_000) });
    await runNoiseCycle(h.deps);
    // push (t=0) -> settle poll (t=20s) -> pause 180 s (t=200s) -> push -> poll (t=220s) -> pause (t=400s) -> push -> poll (t=420s) -> pause (t=600s) -> stop
    expect(h.events.filter((e) => e.startsWith("push"))).toHaveLength(3);
  });

  it("stops when asked, without another push", async () => {
    const h = harness({ outcomes: { A: [sent("X")], B: [sent("Y")] }, gaps: [0] });
    let stop = false;
    h.deps.isStopping = () => stop;
    const tick = h.deps.chains[0]!.tick;
    h.deps.chains[0]!.tick = async () => {
      stop = true;
      return tick();
    };
    await runNoiseCycle(h.deps);
    expect(h.events.filter((e) => e.startsWith("push"))).toEqual(["push A"]);
  });
});
