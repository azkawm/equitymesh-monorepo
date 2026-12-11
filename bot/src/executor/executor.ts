import {
  encodeAbiParameters,
  parseEventLogs,
  stringToHex,
  WaitForTransactionReceiptTimeoutError,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { hookAbi, routerAbi } from "../chain/abis";
import { BUILDER_CODE_CHAIN_IDS } from "../chain/builderCode";
import type { VenueClients } from "../chain/clients";
import { describeRevert } from "../chain/errors";
import { quoteExactIn } from "../chain/quoter";
import { saucerAmountOut, simulateSaucerSwap } from "../chain/saucer";
import type { Policy } from "../config/policy";
import { computeCosts, legFeeQuote, minOutFromQuote, type Costs, type LegGas } from "../math/costs";
import { zeroForOneFor } from "../math/swap";
import type { MarketSnapshot } from "../monitor/types";
import type { HookState, RiskVerdict } from "../risk/riskEngine";

/**
 * Executor (BOT_SPEC.md section 3): freshness gate, fresh quote + on-chain min-out/deadline
 * per leg, pre-send simulation of BOTH legs (nothing is sent if either would revert),
 * concurrent send, receipts, and the single-retry rule for a one-sided fill.
 */

export const EXECUTOR_TAG: Hex = stringToHex("equitymesh-baseline-bot", { size: 32 });
const HOOK_DATA: Hex = encodeAbiParameters([{ type: "bytes32" }], [EXECUTOR_TAG]);

export type LegSide = "BUY" | "SELL";
export type LegStatus = "CONFIRMED" | "REVERTED" | "NOT_SENT" | "TIMEOUT";

export interface LegResult {
  side: LegSide;
  chainId: number;
  attempt: number;
  status: LegStatus;
  txHash: Hex | null;
  amountIn: bigint;
  quotedAmountOut: bigint;
  minAmountOut: bigint;
  simulatedAmountOut: bigint | null;
  amountOut: bigint | null;
  deadline: bigint;
  gasUsed: bigint | null;
  effectiveGasPriceWei: bigint | null;
  l1FeeWei: bigint | null;
  blockNumber: bigint | null;
  revertReason: string | null;
  hookEvents: number;
}

export type ExecutionOutcome = "SIMULATED" | "EXECUTED" | "PARTIAL" | "FAILED" | "STALE" | "TIMEOUT" | "SKIPPED";

export interface ExecutionResult {
  outcome: ExecutionOutcome;
  reasonCode: string;
  dryRun: boolean;
  legs: LegResult[];
  /** Realized costs, only when both legs ended CONFIRMED (incl. a successful retry). */
  actual: Costs | null;
}

/** The traded stock's venues (one market) and a fresh hook-state reader for them. */
export interface ExecutionVenues {
  clients: VenueClients[];
  readHookState: (chainId: number) => Promise<HookState>;
}

export interface ExecutorOptions {
  policy: Readonly<Policy>;
  dryRun: boolean;
  /** Default for execute() calls without explicit venues (single-market use, tests). */
  readHookState?: (chainId: number) => Promise<HookState>;
  receiptTimeoutMs?: number;
  now?: () => number;
  /** ERC-8021 Builder Code suffix, appended to swaps on Base chains only (see chain/builderCode.ts). */
  builderCodeSuffix?: Hex;
}

interface LegPlan {
  side: LegSide;
  vc: VenueClients;
  quoteToStock: boolean;
  amountIn: bigint;
  quoted: bigint;
  minOut: bigint;
  deadline: bigint;
  attempt: number;
}

function venueOf(clients: VenueClients[], chainId: number): VenueClients {
  const vc = clients.find((c) => c.venue.chainId === chainId);
  if (!vc) throw new Error(`no venue for chain ${chainId}`);
  return vc;
}

export class Executor {
  /** chainId -> tx hash still awaiting a receipt. While set, no new trade touches that chain (any stock). */
  private readonly inFlight = new Map<number, Hex>();

  constructor(
    private readonly clients: VenueClients[],
    private readonly opts: ExecutorOptions,
  ) {}

  get pendingTransactions(): ReadonlyMap<number, Hex> {
    return this.inFlight;
  }

  /**
   * `venues` = the traded stock's pools; defaults to the constructor's clients. In-flight tracking is per
   * chain across all stocks, because every stock on a chain is traded from the same bot account.
   */
  async execute(verdict: RiskVerdict, market: MarketSnapshot, venues?: ExecutionVenues): Promise<ExecutionResult> {
    const { policy, dryRun } = this.opts;
    const ctx: ExecutionVenues = venues ?? {
      clients: this.clients,
      readHookState: this.opts.readHookState ?? (() => Promise.reject(new Error("executor: no hook-state reader"))),
    };
    const now = this.opts.now ?? Date.now;
    if (!verdict.approved) throw new Error("executor received a rejected verdict");

    const result = (outcome: ExecutionOutcome, reasonCode: string, legs: LegResult[] = [], actual: Costs | null = null) => ({
      outcome,
      reasonCode,
      dryRun,
      legs,
      actual,
    });

    if (now() - verdict.decidedAt > policy.approvalMaxAgeSec * 1000) return result("STALE", "APPROVAL_STALE");
    if (this.inFlight.has(verdict.buyChainId) || this.inFlight.has(verdict.sellChainId)) {
      return result("SKIPPED", "TX_IN_FLIGHT");
    }

    const buyVc = venueOf(ctx.clients, verdict.buyChainId);
    const sellVc = venueOf(ctx.clients, verdict.sellChainId);
    const deadline = BigInt(Math.floor(now() / 1000) + policy.deadlineSec);

    // Fresh quotes immediately before signing (the sell leg sells the risk engine's quoted stock amount).
    const [buyQuote, sellQuote] = await Promise.all([
      quoteExactIn(buyVc, true, verdict.quoteIn),
      quoteExactIn(sellVc, false, verdict.quotedStockOut),
    ]);
    const plans: LegPlan[] = [
      this.plan("BUY", buyVc, true, verdict.quoteIn, buyQuote, deadline, 1),
      this.plan("SELL", sellVc, false, verdict.quotedStockOut, sellQuote, deadline, 1),
    ];

    // Simulate both legs from the bot's address. If either would revert, send nothing.
    const sims = await Promise.allSettled(plans.map((p) => this.simulate(p)));
    const legs = plans.map((p, i) => {
      const s = sims[i]!;
      return s.status === "fulfilled"
        ? this.emptyLeg(p, { simulatedAmountOut: s.value.result })
        : this.emptyLeg(p, { revertReason: `simulation: ${describeRevert(s.reason)}` });
    });
    if (sims.some((s) => s.status === "rejected")) return result("FAILED", "LEG_SIMULATION_FAILED", legs);
    if (dryRun) return result("SIMULATED", "APPROVED", legs);

    // LIVE: send both legs at the same time (different chains, independent nonces).
    const sent = await Promise.all(
      plans.map(async (p, i) => ({
        ...(await this.sendAndWait(p, (sims[i] as PromiseFulfilledResult<{ request: unknown }>).value.request)),
        simulatedAmountOut: legs[i]!.simulatedAmountOut, // keep the pre-send simulation in the log
      })),
    );

    if (sent.some((l) => l.status === "TIMEOUT")) return result("TIMEOUT", "LEG_TIMEOUT_UNRESOLVED", sent);

    const [buyLeg, sellLeg] = sent as [LegResult, LegResult];
    const ok = (l: LegResult) => l.status === "CONFIRMED";
    if (ok(buyLeg) && ok(sellLeg)) {
      return result("EXECUTED", "APPROVED", sent, this.actualCosts(market, verdict, buyLeg, sellLeg, []));
    }
    if (!ok(buyLeg) && !ok(sellLeg)) return result("FAILED", "BOTH_LEGS_FAILED", sent);

    // Exactly one leg filled: one retry of the failed leg if policy allows (BOT_SPEC 3.3).
    const failedIdx = ok(buyLeg) ? 1 : 0;
    const retry = await this.retry(plans[failedIdx]!, sent[failedIdx]!, sent[1 - failedIdx]!, verdict, market, ctx.readHookState);
    const allLegs = [...sent, retry];
    if (retry.status === "TIMEOUT") return result("TIMEOUT", "LEG_TIMEOUT_UNRESOLVED", allLegs);
    if (!ok(retry)) return result("PARTIAL", "LEG_FAILED", allLegs);

    const finalBuy = failedIdx === 0 ? retry : buyLeg;
    const finalSell = failedIdx === 1 ? retry : sellLeg;
    return result("EXECUTED", "APPROVED", allLegs, this.actualCosts(market, verdict, finalBuy, finalSell, [sent[failedIdx]!]));
  }

  // ------------------------------------------------------------------

  private plan(side: LegSide, vc: VenueClients, quoteToStock: boolean, amountIn: bigint, quoted: bigint, deadline: bigint, attempt: number): LegPlan {
    return { side, vc, quoteToStock, amountIn, quoted, minOut: minOutFromQuote(quoted, this.opts.policy.maxSlippageBps), deadline, attempt };
  }

  /** Simulated swap from the bot: { request to send, amount out in the bot's units }. */
  private async simulate(p: LegPlan): Promise<{ request: unknown; result: bigint }> {
    const venue = p.vc.venue;
    if (venue.venueType === "saucerswap-v2") {
      return simulateSaucerSwap({ venue, publicClient: p.vc.publicClient }, p.vc.walletClient.account, {
        quoteToStock: p.quoteToStock,
        amountIn: p.amountIn,
        minOut: p.minOut,
        deadline: p.deadline,
      });
    }
    const d = venue.deployment;
    // The suffix is part of the simulated call too, so the request that is sent carries it.
    const suffix = this.opts.builderCodeSuffix;
    return p.vc.publicClient.simulateContract({
      account: p.vc.walletClient.account,
      address: d.router,
      abi: routerAbi,
      functionName: "swapExactInputSingle",
      args: [venue.poolKey, zeroForOneFor(d.stockIsCurrency0, p.quoteToStock), p.amountIn, p.minOut, p.deadline, HOOK_DATA],
      ...(suffix && BUILDER_CODE_CHAIN_IDS.has(venue.chainId) ? { dataSuffix: suffix } : {}),
    });
  }

  private emptyLeg(p: LegPlan, extra: Partial<LegResult> = {}): LegResult {
    return {
      side: p.side,
      chainId: p.vc.venue.chainId,
      attempt: p.attempt,
      status: "NOT_SENT",
      txHash: null,
      amountIn: p.amountIn,
      quotedAmountOut: p.quoted,
      minAmountOut: p.minOut,
      simulatedAmountOut: null,
      amountOut: null,
      deadline: p.deadline,
      gasUsed: null,
      effectiveGasPriceWei: null,
      l1FeeWei: null,
      blockNumber: null,
      revertReason: null,
      hookEvents: 0,
      ...extra,
    };
  }

  private async sendAndWait(p: LegPlan, request: unknown): Promise<LegResult> {
    const chainId = p.vc.venue.chainId;
    let hash: Hex;
    try {
      hash = await p.vc.walletClient.writeContract(request as Parameters<VenueClients["walletClient"]["writeContract"]>[0]);
    } catch (err) {
      return this.emptyLeg(p, { revertReason: `send failed: ${describeRevert(err)}` });
    }
    this.inFlight.set(chainId, hash);

    let receipt: TransactionReceipt;
    try {
      receipt = await p.vc.publicClient.waitForTransactionReceipt({ hash, timeout: this.opts.receiptTimeoutMs ?? 90_000 });
    } catch (err) {
      // Unknown state: keep the chain marked in-flight. Never resend blindly (BOT_SPEC 3.2).
      const why = err instanceof WaitForTransactionReceiptTimeoutError ? "receipt timeout" : describeRevert(err);
      return this.emptyLeg(p, { status: "TIMEOUT", txHash: hash, revertReason: why });
    }
    this.inFlight.delete(chainId);

    const base = {
      txHash: hash,
      gasUsed: receipt.gasUsed,
      effectiveGasPriceWei: receipt.effectiveGasPrice,
      l1FeeWei: (receipt as TransactionReceipt & { l1Fee?: bigint | null }).l1Fee ?? null,
      blockNumber: receipt.blockNumber,
    };
    if (receipt.status !== "success") {
      return this.emptyLeg(p, { ...base, status: "REVERTED", revertReason: await this.explainRevert(p) });
    }

    const venue = p.vc.venue;
    const bot = p.vc.walletClient.account.address;
    if (venue.venueType === "saucerswap-v2") {
      return this.emptyLeg(p, { ...base, status: "CONFIRMED", amountOut: saucerAmountOut(venue, receipt, bot, p.quoteToStock), hookEvents: 0 });
    }
    const d = venue.deployment;
    const swaps = parseEventLogs({ abi: routerAbi, eventName: "SwapExecuted", logs: receipt.logs }).filter(
      (l) => l.address.toLowerCase() === d.router.toLowerCase() && l.args.trader.toLowerCase() === bot.toLowerCase(),
    );
    const hookEvents = parseEventLogs({ abi: hookAbi, eventName: "EquityMeshSwap", logs: receipt.logs }).filter(
      (l) => l.address.toLowerCase() === d.hook.toLowerCase() && l.args.executorTag === EXECUTOR_TAG,
    ).length;
    return this.emptyLeg(p, { ...base, status: "CONFIRMED", amountOut: swaps[0]?.args.amountOut ?? null, hookEvents });
  }

  /** Best effort: re-simulate the same call to name the revert (state may have moved since). */
  private async explainRevert(p: LegPlan): Promise<string> {
    try {
      await this.simulate(p);
      return "reverted on-chain (re-simulation now succeeds; state changed)";
    } catch (err) {
      return `reverted on-chain: ${describeRevert(err)}`;
    }
  }

  /** BOT_SPEC 3.3: one retry of the failed leg if the realized net loss stays within policy. */
  private async retry(
    failedPlan: LegPlan,
    failedLeg: LegResult,
    okLeg: LegResult,
    verdict: RiskVerdict,
    market: MarketSnapshot,
    readHookState: ExecutionVenues["readHookState"],
  ): Promise<LegResult> {
    const { policy } = this.opts;
    const now = this.opts.now ?? Date.now;
    const chainId = failedPlan.vc.venue.chainId;
    const skip = (why: string) => this.emptyLeg({ ...failedPlan, attempt: 2 }, { revertReason: `retry skipped: ${why}` });

    try {
      const hook = await readHookState(chainId);
      if (hook.paused) return skip("venue paused");
      const quoted = await quoteExactIn(failedPlan.vc, failedPlan.quoteToStock, failedPlan.amountIn);
      const plan = this.plan(failedPlan.side, failedPlan.vc, failedPlan.quoteToStock, failedPlan.amountIn, quoted,
        BigInt(Math.floor(now() / 1000) + policy.deadlineSec), 2);

      // Realized net if the retry fills at the fresh quote.
      const buyLeg = failedPlan.side === "BUY" ? { ...failedLeg, amountOut: quoted } : okLeg;
      const sellLeg = failedPlan.side === "SELL" ? { ...failedLeg, amountOut: quoted } : okLeg;
      const projected = this.actualCosts(market, verdict, buyLeg, sellLeg, [failedLeg]);
      if (projected.net < -policy.maxRetryLoss) {
        return skip(`projected net ${projected.net} below -${policy.maxRetryLoss}`);
      }

      const sim = await this.simulate(plan).catch((err: unknown) => err);
      if (!(sim && typeof sim === "object" && "request" in sim)) return skip(`simulation: ${describeRevert(sim)}`);
      return await this.sendAndWait(plan, (sim as { request: unknown }).request);
    } catch (err) {
      return skip(describeRevert(err));
    }
  }

  /**
   * Realized costs from confirmed legs, using actual gas (incl. L1 fee). Gas spent on failed
   * attempts is added to that side's gas cost.
   */
  private actualCosts(market: MarketSnapshot, verdict: RiskVerdict, buyLeg: LegResult, sellLeg: LegResult, wasted: LegResult[]): Costs {
    const buyV = market.venues.find((v) => v.chainId === verdict.buyChainId)!;
    const sellV = market.venues.find((v) => v.chainId === verdict.sellChainId)!;
    const gasOf = (l: LegResult, fallback: LegGas): LegGas =>
      l.gasUsed === null
        ? fallback
        : { gasUnits: l.gasUsed, gasPriceWei: l.effectiveGasPriceWei ?? 0n, l1FeeWei: l.l1FeeWei ?? 0n, ethPriceE8: fallback.ethPriceE8 };

    const costs = computeCosts({
      quoteIn: buyLeg.amountIn,
      stockOut: buyLeg.amountOut ?? buyLeg.quotedAmountOut,
      quoteOut: sellLeg.amountOut ?? sellLeg.quotedAmountOut,
      buyMidE8: buyV.midPriceE8,
      sellMidE8: sellV.midPriceE8,
      buyLpFee: buyV.lpFee,
      sellLpFee: sellV.lpFee,
      buyGas: gasOf(buyLeg, verdict.buyGas),
      sellGas: gasOf(sellLeg, verdict.sellGas),
      rebalanceReserveBps: this.opts.policy.rebalanceReserveBps,
    });

    for (const w of wasted) {
      if (w.gasUsed === null) continue;
      const extra = legFeeQuote(gasOf(w, w.side === "BUY" ? verdict.buyGas : verdict.sellGas));
      if (w.side === "BUY") costs.gasBuy += extra;
      else costs.gasSell += extra;
      costs.net -= extra;
    }
    return costs;
  }
}

