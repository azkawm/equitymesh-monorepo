import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, WaitForTransactionReceiptTimeoutError, type Address, type Hex } from "viem";
import { baseSepolia, unichainSepolia } from "viem/chains";
import { hookAbi, routerAbi } from "../src/chain/abis";
import type { VenueClients } from "../src/chain/clients";
import { parseEnv } from "../src/config/env";
import { policyFromEnv } from "../src/config/policy";
import { EXECUTOR_TAG, Executor } from "../src/executor/executor";
import { quoteExactInputLocal, zeroForOneFor } from "../src/math/swap";
import { evaluateProposal } from "../src/risk/riskEngine";
import { baselineStrategy } from "../src/strategy/baseline";
import { buildContext } from "../src/strategy/types";
import type { VenueSnapshot } from "../src/monitor/types";
import { localQuoter, market, QUOTE, SCENARIO_1, STOCK, venue } from "./fixtures";

const policy = policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: "0x" + "11".repeat(32) }));
const BOT: Address = "0x00000000000000000000000000000000000000B0";
const T0 = 1_000_000;

type Receipt = "success" | "reverted" | "timeout";
interface Behavior {
  simulateSwap?: (call: number) => "ok" | Error; // pre-send simulation of swapExactInputSingle
  receipt?: (send: number) => Receipt; // outcome of each sent transaction
  quoteFactor?: (call: number) => bigint; // scales quoter output (percent), e.g. to make a retry unprofitable
}

/** Fake chain: quoter + router simulation from the local swap model, scripted sends/receipts. */
function fakeVenue(v: VenueSnapshot, b: Behavior = {}) {
  const addr = (n: number) => `0x${(v.chainId * 16 + n).toString(16).padStart(40, "0")}` as Address;
  const d = { router: addr(1), hook: addr(2), quoter: addr(3), stockIsCurrency0: true, poolId: ("0x" + "ab".repeat(32)) as Hex };
  const counters = { quotes: 0, swapSims: 0, sends: 0 };
  const sentSuffixes: (Hex | undefined)[] = [];
  const requests = new Map<Hex, readonly unknown[]>();
  const pool = { sqrtPriceX96: v.sqrtPriceX96, liquidity: v.liquidity, lpFee: v.lpFee };
  const out = (zeroForOne: boolean, amountIn: bigint) => quoteExactInputLocal(pool, zeroForOne, amountIn).amountOut;

  const publicClient = {
    async simulateContract(args: { functionName: string; args: readonly unknown[] }) {
      if (args.functionName === "quoteExactInputSingle") {
        const p = args.args[0] as { zeroForOne: boolean; exactAmount: bigint };
        const n = ++counters.quotes;
        return { result: [(out(p.zeroForOne, p.exactAmount) * (b.quoteFactor?.(n) ?? 100n)) / 100n, 0n] };
      }
      const n = ++counters.swapSims;
      const verdict = b.simulateSwap?.(n) ?? "ok";
      if (verdict instanceof Error) throw verdict;
      const [, zeroForOne, amountIn] = args.args as [unknown, boolean, bigint];
      return { result: out(zeroForOne, amountIn), request: { ...args } };
    },
    async waitForTransactionReceipt({ hash }: { hash: Hex }) {
      const n = Number(BigInt(hash) % 1000n);
      const r = b.receipt?.(n) ?? "success";
      if (r === "timeout") throw new WaitForTransactionReceiptTimeoutError({ hash });
      const [, zeroForOne, amountIn] = requests.get(hash) as [unknown, boolean, bigint];
      const amountOut = out(zeroForOne, amountIn);
      const logs =
        r === "success"
          ? [
              {
                address: d.router,
                topics: encodeEventTopics({ abi: routerAbi, eventName: "SwapExecuted", args: { poolId: d.poolId, trader: BOT } }),
                data: encodeAbiParameters([{ type: "bool" }, { type: "uint256" }, { type: "uint256" }], [zeroForOne, amountIn, amountOut]),
              },
              {
                address: d.hook,
                topics: encodeEventTopics({ abi: hookAbi, eventName: "EquityMeshSwap", args: { poolId: d.poolId, sender: d.router, executorTag: EXECUTOR_TAG } }),
                data: encodeAbiParameters([{ type: "int128" }, { type: "int128" }, { type: "uint160" }, { type: "int24" }], [1n, -1n, v.sqrtPriceX96, 0]),
              },
            ]
          : [];
      return { status: r, gasUsed: 135_000n, effectiveGasPrice: 5_000_000n, l1Fee: 100_000_000n, blockNumber: 10n, logs };
    },
  };
  const walletClient = {
    account: { address: BOT },
    async writeContract(request: { args: readonly unknown[]; dataSuffix?: Hex }) {
      const n = ++counters.sends;
      sentSuffixes.push(request.dataSuffix);
      const hash = `0x${(v.chainId * 1000 + n).toString(16).padStart(64, "0")}` as Hex;
      requests.set(hash, request.args);
      return hash;
    },
  };
  const vc = {
    venue: {
      chain: v.chainId === 84532 ? baseSepolia : unichainSepolia,
      chainId: v.chainId,
      name: v.name,
      rpcUrl: "http://fake",
      rpcIsPublicFallback: false,
      opStack: true,
      swapGas: 160_000n,
      deployment: d,
      poolKey: { currency0: addr(4), currency1: addr(5), fee: 3000, tickSpacing: 60, hooks: d.hook },
    },
    publicClient,
    walletClient,
  } as unknown as VenueClients;
  return { vc, counters, sentSuffixes };
}

/** Fork scenario 1 prices: buy Base (176.40 USD), sell Unichain (183.60 USD). */
async function setup(opts: { base?: Behavior; uni?: Behavior; dryRun?: boolean; executeAt?: number; builderCodeSuffix?: Hex } = {}) {
  const base = venue(84532, SCENARIO_1.base);
  const uni = venue(1301, SCENARIO_1.uni);
  const m = market([base, uni]);
  const quote = localQuoter(m);
  const readHookState = async () => ({ paused: false, maxQuotePerSwap: 25_000n * QUOTE, maxStockPerSwap: 153n * STOCK });
  const proposal = await baselineStrategy.propose({ market: m, policy, context: buildContext(m, "UNKNOWN"), quote });
  const verdict = await evaluateProposal(proposal, m, policy, { quote, readHookState, now: () => T0 });
  expect(verdict.approved).toBe(true);

  const fb = fakeVenue(base, opts.base);
  const fu = fakeVenue(uni, opts.uni);
  const executor = new Executor([fb.vc, fu.vc], {
    policy,
    dryRun: opts.dryRun ?? false,
    readHookState,
    now: () => opts.executeAt ?? T0 + 1_000,
    builderCodeSuffix: opts.builderCodeSuffix,
  });
  return { executor, verdict, m, fb, fu, readHookState, base, uni };
}

const revert = (name: string) => Object.assign(new Error(name), { shortMessage: name });

describe("executor", () => {
  it("appends the Builder Code suffix to the Base leg only", async () => {
    const suffix: Hex = "0x62635f6d376664643270650b0080218021802180218021802180218021";
    const { executor, verdict, m, fb, fu } = await setup({ builderCodeSuffix: suffix });
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("EXECUTED");
    expect(fb.sentSuffixes).toEqual([suffix]); // Base Sepolia
    expect(fu.sentSuffixes).toEqual([undefined]); // Unichain Sepolia
  });

  it("sends no suffix when no Builder Code is configured", async () => {
    const { executor, verdict, m, fb, fu } = await setup();
    await executor.execute(verdict, m);
    expect([...fb.sentSuffixes, ...fu.sentSuffixes]).toEqual([undefined, undefined]);
  });

  it("DRY_RUN simulates both legs and sends nothing", async () => {
    const { executor, verdict, m, fb, fu } = await setup({ dryRun: true });
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("SIMULATED");
    expect(r.legs.map((l) => l.status)).toEqual(["NOT_SENT", "NOT_SENT"]);
    expect(r.legs.every((l) => l.simulatedAmountOut !== null && l.simulatedAmountOut >= l.minAmountOut)).toBe(true);
    expect(fb.counters.sends + fu.counters.sends).toBe(0);
  });

  it("refuses an approval older than APPROVAL_MAX_AGE_SEC", async () => {
    const { executor, verdict, m, fb } = await setup({ executeAt: T0 + 16_000 });
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("STALE");
    expect(r.reasonCode).toBe("APPROVAL_STALE");
    expect(fb.counters.swapSims).toBe(0);
  });

  it("sends nothing if either leg fails its pre-send simulation", async () => {
    const { executor, verdict, m, fb, fu } = await setup({ uni: { simulateSwap: () => revert("SwapsPaused") } });
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("FAILED");
    expect(r.reasonCode).toBe("LEG_SIMULATION_FAILED");
    expect(r.legs[1]!.revertReason).toContain("SwapsPaused");
    expect(fb.counters.sends + fu.counters.sends).toBe(0);
  });

  it("both legs confirmed -> EXECUTED with realized costs from receipts", async () => {
    const { executor, verdict, m } = await setup();
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("EXECUTED");
    expect(r.legs.map((l) => [l.side, l.status, l.hookEvents])).toEqual([
      ["BUY", "CONFIRMED", 1],
      ["SELL", "CONFIRMED", 1],
    ]);
    expect(r.legs.every((l) => l.simulatedAmountOut !== null && l.simulatedAmountOut === l.amountOut)).toBe(true);
    expect(r.actual).not.toBeNull();
    expect(r.actual!.gasUnitsBuy).toBe(135_000n); // from the receipt, not the pre-trade estimate
    expect(r.actual!.net > 67n * QUOTE).toBe(true);
    expect(executor.pendingTransactions.size).toBe(0);
  });

  it("one leg reverts, the retry fills -> EXECUTED with 3 legs", async () => {
    const { executor, verdict, m, fu } = await setup({ uni: { receipt: (n) => (n === 1 ? "reverted" : "success") } });
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("EXECUTED");
    expect(r.legs.map((l) => `${l.side}#${l.attempt}:${l.status}`)).toEqual(["BUY#1:CONFIRMED", "SELL#1:REVERTED", "SELL#2:CONFIRMED"]);
    expect(fu.counters.sends).toBe(2);
    // gas of the failed attempt is charged to the sell side
    expect(r.actual!.gasSell > r.actual!.gasBuy).toBe(true);
  });

  it("one leg reverts and the retry would lose too much -> PARTIAL, retry skipped", async () => {
    const { executor, verdict, m, fu } = await setup({
      uni: { receipt: () => "reverted", quoteFactor: (n) => (n >= 2 ? 50n : 100n) }, // retry quote halves
    });
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("PARTIAL");
    expect(r.reasonCode).toBe("LEG_FAILED");
    expect(r.legs[2]!.status).toBe("NOT_SENT");
    expect(r.legs[2]!.revertReason).toContain("retry skipped");
    expect(fu.counters.sends).toBe(1);
  });

  it("both legs revert -> FAILED / BOTH_LEGS_FAILED, no retry", async () => {
    const { executor, verdict, m } = await setup({ base: { receipt: () => "reverted" }, uni: { receipt: () => "reverted" } });
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("FAILED");
    expect(r.reasonCode).toBe("BOTH_LEGS_FAILED");
    expect(r.legs).toHaveLength(2);
  });

  it("receipt timeout -> TIMEOUT, chain stays in-flight, next trade is SKIPPED (never resends blindly)", async () => {
    const { executor, verdict, m, fb } = await setup({ base: { receipt: () => "timeout" } });
    const r = await executor.execute(verdict, m);
    expect(r.outcome).toBe("TIMEOUT");
    expect(r.reasonCode).toBe("LEG_TIMEOUT_UNRESOLVED");
    expect(executor.pendingTransactions.has(84532)).toBe(true);

    const again = await executor.execute(verdict, m);
    expect(again.outcome).toBe("SKIPPED");
    expect(again.reasonCode).toBe("TX_IN_FLIGHT");
    expect(fb.counters.sends).toBe(1);
  });

  it("a pending transaction blocks its chain for every stock, not only the one that sent it", async () => {
    const { executor, verdict, m, readHookState, base, uni } = await setup({ base: { receipt: () => "timeout" } });
    expect((await executor.execute(verdict, m)).outcome).toBe("TIMEOUT"); // NVDA leg stuck on Base

    // another stock's pools on the same two chains (own clients, same chain ids)
    const otherBase = fakeVenue(base);
    const otherUni = fakeVenue(uni);
    const r = await executor.execute(verdict, market([base, uni], "AAPL"), { clients: [otherBase.vc, otherUni.vc], readHookState });
    expect(r.reasonCode).toBe("TX_IN_FLIGHT");
    expect(otherBase.counters.sends + otherUni.counters.sends).toBe(0);
  });

  it("trades through the venues passed per call (the chosen stock's pools)", async () => {
    const { verdict, m, fb, fu, readHookState, base, uni } = await setup();
    const executor = new Executor([], { policy, dryRun: false, now: () => T0 + 1_000 }); // no default venues
    const aaplBase = fakeVenue(base);
    const aaplUni = fakeVenue(uni);
    const r = await executor.execute(verdict, m, { clients: [aaplBase.vc, aaplUni.vc], readHookState });
    expect(r.outcome).toBe("EXECUTED");
    expect(aaplBase.counters.sends + aaplUni.counters.sends).toBe(2);
    expect(fb.counters.sends + fu.counters.sends).toBe(0);
  });
});
