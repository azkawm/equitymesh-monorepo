import { createHash } from "node:crypto";
import { formatUnits } from "viem";
import { z } from "zod";
import { ModelError, type CompleteFn, type ModelReply } from "../ai/model";
import { QUOTE_UNIT, STOCK_UNIT } from "../config/assets";
import type { MarketSnapshot, VenueSnapshot } from "../monitor/types";
import { baselineStrategy, localGross, MIN_SIZE, optimalSizeLocal } from "./baseline";
import { noAction, type Proposal, type QuoteFn, type Strategy, type StrategyInput } from "./types";

/**
 * ai-selector-v1: a model chooses ONE of the trades the bot computed, or WAIT.
 *
 * What the model decides: which route (buy venue -> sell venue) and which size, or nothing.
 * What it never decides: addresses, raw amounts, calldata, min-out, deadlines. Those come from
 * code. Every candidate is quoted live before the model sees it, and whatever it picks goes
 * through the same risk engine and executor as the baseline's proposal; nothing here can loosen a
 * limit. A model error, a bad answer or an unknown candidate id means no trade, never a guess.
 *
 * Modes (STRATEGY): "ai" proposes the model's pick; "ai-shadow" proposes the baseline's trade and
 * only records what the model would have done, so the two can be compared before the model trades.
 */

export const AI_ID = "ai-selector-v1";

export interface Candidate {
  id: string;
  buyChainId: number;
  sellChainId: number;
  quoteIn: bigint;
  expectedStockOut: bigint;
  expectedQuoteOut: bigint;
  expectedGross: bigint;
}

export interface AiOptions {
  complete: CompleteFn;
  /** the model name asked for; the reply's own name is recorded when it differs */
  model: string;
  mode: "ai" | "ai-shadow";
  maxCandidates: number;
  /** largest candidate size (quote units, 6 decimals) */
  maxQuoteIn: bigint;
  maxCallsPerHour: number;
  /** When set, only routes that buy or sell on this chain are offered (e.g. 296 to put Hedera in every decision). */
  focusChainId?: number | null;
  now?: () => number;
}

const reasonSelect = z.enum(["NET_AFTER_COSTS", "INVENTORY_READINESS", "BALANCED"]);
const reasonWait = z.enum(["PRESERVE_INVENTORY", "UNCERTAIN", "NO_SUITABLE_CANDIDATE"]);
const rationale = z.string().trim().min(1).max(300);

/** Version 1 of the model's answer. Extra fields are rejected, not ignored. */
export const choiceSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("SELECT"), candidateId: z.string().min(1).max(8), reasonCode: reasonSelect, rationale }),
  z.strictObject({ action: z.literal("WAIT"), candidateId: z.null(), reasonCode: reasonWait, rationale }),
]);
export type AiChoice = z.infer<typeof choiceSchema>;

const SYSTEM = [
  "You choose the next trade for an automated liquidity agent that keeps one tokenized stock at one price across chains.",
  "You are given candidate trades: buy the stock on one venue, sell it on another, at a stated size.",
  "Choose exactly one candidate, or WAIT.",
  "Prefer the candidate with the best profit after costs. Expected gross is before gas and fees the risk engine adds, so a small gross is not a reason to trade.",
  "Consider the bot's inventory on each venue and the recent cycles. WAIT when no candidate is clearly worth it.",
  "A separate deterministic risk engine re-checks and may reject your choice. You cannot change limits, sizes or addresses.",
  "Use only the data given. Do not invent candidates or numbers.",
  'Answer with one JSON object and nothing else, in one of these two forms:',
  '{"action":"SELECT","candidateId":"<an id from the list>","reasonCode":"NET_AFTER_COSTS"|"INVENTORY_READINESS"|"BALANCED","rationale":"<one short sentence>"}',
  '{"action":"WAIT","candidateId":null,"reasonCode":"PRESERVE_INVENTORY"|"UNCERTAIN"|"NO_SUITABLE_CANDIDATE","rationale":"<one short sentence>"}',
].join("\n");

const usd = (raw: bigint) => formatUnits(raw, 6);
const priceUsd = (e8: bigint) => formatUnits(e8, 8);

/**
 * Candidate trades for one stock: every ordered pair of active venues where the sell venue is richer,
 * at the gross-maximising size and at half and a quarter of it, capped at `maxQuoteIn`. The best
 * `maxCandidates` by local gross are quoted on chain; only those with a positive quoted gross are returned.
 * With `focusChainId`, only routes that buy or sell on that chain are considered. A candidate whose live quote fails
 * is dropped, not fatal (one flaky RPC must not cancel the others); if every quote fails, the call throws.
 */
export async function buildCandidates(
  market: MarketSnapshot,
  quote: QuoteFn,
  maxCandidates: number,
  maxQuoteIn: bigint,
  focusChainId: number | null = null,
): Promise<Candidate[]> {
  const venues = market.venues.filter((v) => market.activeChainIds.includes(v.chainId));
  type Local = { buy: VenueSnapshot; sell: VenueSnapshot; size: bigint; gross: bigint };
  const locals: Local[] = [];
  for (const buy of venues) {
    for (const sell of venues) {
      if (buy.chainId === sell.chainId || sell.midPriceE8 <= buy.midPriceE8) continue;
      if (focusChainId !== null && buy.chainId !== focusChainId && sell.chainId !== focusChainId) continue;
      const best = optimalSizeLocal(buy, sell);
      if (best === 0n) continue;
      const cap = (n: bigint) => (n > maxQuoteIn ? maxQuoteIn : n);
      const sizes = new Set([cap(best), cap(best / 2n), cap(best / 4n)].filter((s) => s >= MIN_SIZE));
      for (const size of sizes) {
        const gross = localGross(buy, sell, size).gross;
        if (gross > 0n) locals.push({ buy, sell, size, gross });
      }
    }
  }
  locals.sort((a, b) => (b.gross > a.gross ? 1 : b.gross < a.gross ? -1 : 0));
  const picked = locals.slice(0, maxCandidates);

  const settled = await Promise.allSettled(
    picked.map(async (l) => {
      const stockOut = await quote(l.buy.chainId, true, l.size);
      const quoteOut = await quote(l.sell.chainId, false, stockOut);
      return { l, stockOut, quoteOut, gross: quoteOut - l.size };
    }),
  );
  const quoted = settled.flatMap((s) => (s.status === "fulfilled" ? [s.value] : []));
  if (picked.length > 0 && quoted.length === 0) {
    const first = settled.find((s): s is PromiseRejectedResult => s.status === "rejected");
    throw new Error(`every candidate quote failed: ${first?.reason instanceof Error ? first.reason.message : String(first?.reason)}`.slice(0, 300));
  }
  return quoted
    .filter((q) => q.gross > 0n)
    .sort((a, b) => (b.gross > a.gross ? 1 : b.gross < a.gross ? -1 : 0))
    .map((q, i) => ({
      id: `c${i + 1}`,
      buyChainId: q.l.buy.chainId,
      sellChainId: q.l.sell.chainId,
      quoteIn: q.l.size,
      expectedStockOut: q.stockOut,
      expectedQuoteOut: q.quoteOut,
      expectedGross: q.gross,
    }));
}

/** Stable digest of the candidate set, kept in the cycle record so a decision can be tied to what the model saw. */
export function candidatesHash(cs: Candidate[]): string {
  const canon = cs.map((c) => [c.id, c.buyChainId, c.sellChainId, c.quoteIn.toString(), c.expectedGross.toString()]);
  return createHash("sha256").update(JSON.stringify(canon)).digest("hex").slice(0, 12);
}

/** The structured data the model sees. Amounts are decimal strings in USD; no keys, addresses or calldata. */
export function modelInput(input: StrategyInput, cs: Candidate[]) {
  const { market, policy, context } = input;
  const name = (id: number) => market.venues.find((v) => v.chainId === id)?.name ?? String(id);
  return {
    stock: market.ticker,
    marketSession: context.marketSession,
    gapBps: market.gapBps,
    minNetProfitUsd: usd(policy.minNetProfit),
    venues: market.venues.map((v) => ({
      chainId: v.chainId,
      name: v.name,
      paused: v.hook.paused,
      priceUsd: priceUsd(v.midPriceE8),
      botQuoteUsd: usd(v.bot.quote),
      botStockValueUsd: usd((v.bot.stock * v.midPriceE8) / 10n ** 8n / (STOCK_UNIT / QUOTE_UNIT)),
    })),
    candidates: cs.map((c) => ({
      id: c.id,
      buy: name(c.buyChainId),
      sell: name(c.sellChainId),
      sizeUsd: usd(c.quoteIn),
      expectedGrossUsd: usd(c.expectedGross),
    })),
    recentCycles: context.recentCycles.slice(-5),
  };
}

/** Extracts and validates the model's JSON (tolerates a code fence around it). */
export function parseChoice(text: string): AiChoice {
  let t = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  if (fenced) t = fenced[1]!;
  const start = t.indexOf("{");
  const end = t.lastIndexOf("}");
  if (start < 0 || end < start) throw new ModelError("answer has no JSON object", "bad_response");
  let json: unknown;
  try {
    json = JSON.parse(t.slice(start, end + 1));
  } catch {
    throw new ModelError("answer is not valid JSON", "bad_response");
  }
  const r = choiceSchema.safeParse(json);
  if (!r.success) throw new ModelError(`answer does not match the schema: ${r.error.issues[0]?.message ?? "invalid"}`, "bad_response");
  return r.data;
}

type Pick = { kind: "SELECT"; cand: Candidate; choice: AiChoice; hash: string; reply: ModelReply; n: number } | { kind: "WAIT"; choice: AiChoice; hash: string; reply: ModelReply; n: number };

export function aiStrategy(opts: AiOptions): Strategy {
  const now = opts.now ?? Date.now;
  let calls: number[] = []; // timestamps of model calls in the last hour

  function budgetLeft(): boolean {
    const cutoff = now() - 3_600_000;
    calls = calls.filter((t) => t > cutoff);
    return calls.length < opts.maxCallsPerHour;
  }

  /** Candidates, then one model call. Returns null when there is nothing to choose between (no model call). */
  async function select(input: StrategyInput): Promise<Pick | null> {
    const cs = await buildCandidates(input.market, input.quote, opts.maxCandidates, opts.maxQuoteIn, opts.focusChainId ?? null);
    if (cs.length === 0) return null;
    if (!budgetLeft()) throw new ModelError(`model call budget of ${opts.maxCallsPerHour} per hour is used up`, "config");
    calls.push(now());
    const hash = candidatesHash(cs);
    const reply = await opts.complete(SYSTEM, JSON.stringify(modelInput(input, cs)));
    const choice = parseChoice(reply.content);
    if (choice.action === "WAIT") return { kind: "WAIT", choice, hash, reply, n: cs.length };
    const cand = cs.find((c) => c.id === choice.candidateId);
    if (!cand) throw new ModelError(`model chose "${choice.candidateId}", which is not a candidate`, "bad_response");
    return { kind: "SELECT", cand, choice, hash, reply, n: cs.length };
  }

  const evidence = (p: Pick, market: MarketSnapshot, tag: string): string[] => {
    const agrees = p.kind === "SELECT" && p.cand.buyChainId === market.cheapestChainId && p.cand.sellChainId === market.richestChainId;
    return [
      `${tag}model:${p.reply.model}`,
      `${tag}candidates:${p.hash}`,
      `${tag}choice:${p.kind === "SELECT" ? p.cand.id : "WAIT"} of ${p.n}`,
      `${tag}baseline-route:${p.kind === "SELECT" ? (agrees ? "same" : "different") : "n/a"}`,
      `${tag}latencyMs:${p.reply.latencyMs}`,
      `${tag}tokens:${p.reply.usage.promptTokens}+${p.reply.usage.completionTokens}`,
    ];
  };

  const failure = (err: unknown): Proposal => {
    const message = err instanceof Error ? err.message : "unknown error";
    const code = err instanceof ModelError && err.message.includes("is not a candidate") ? "AI_INVALID_CHOICE" : err instanceof ModelError && err.kind === "config" ? "AI_BUDGET" : "AI_ERROR";
    return noAction(AI_ID, code, message.slice(0, 300));
  };

  return {
    id: opts.mode === "ai" ? AI_ID : baselineStrategy.id,

    async propose(input: StrategyInput): Promise<Proposal> {
      if (opts.mode === "ai-shadow") {
        // The baseline decides and trades; the model's pick is recorded next to it. A model failure never affects the trade.
        const [base, shadow] = await Promise.all([
          baselineStrategy.propose(input),
          select(input).then(
            (p) => ({ ok: true as const, p }),
            (e: unknown) => ({ ok: false as const, e }),
          ),
        ]);
        const extra = !shadow.ok
          ? [`ai-shadow:error ${(shadow.e instanceof Error ? shadow.e.message : "unknown").slice(0, 120)}`]
          : shadow.p === null
            ? ["ai-shadow:no-candidates"]
            : [...evidence(shadow.p, input.market, "ai-shadow:"), `ai-shadow:agrees-with-baseline:${agreesWith(base, shadow.p)}`];
        return { ...base, contextUsed: [...base.contextUsed, ...extra] };
      }

      const { market } = input;
      if (market.cheapestChainId === null || market.richestChainId === null) {
        return noAction(AI_ID, "INSUFFICIENT_ACTIVE_VENUES", `only ${market.activeChainIds.length} active venue(s)`);
      }
      let pick: Pick | null;
      try {
        pick = await select(input);
      } catch (err) {
        return failure(err);
      }
      if (pick === null) return noAction(AI_ID, "NO_GROSS_EDGE", `gap ${market.gapBps} bps leaves no candidate with a positive quoted gross`);
      const context = evidence(pick, market, "");
      if (pick.kind === "WAIT") {
        return { ...noAction(AI_ID, "AI_WAIT", `${pick.choice.reasonCode}: ${pick.choice.rationale}`, { contextUsed: context }), action: "WAIT" };
      }
      const c = pick.cand;
      return {
        strategyId: AI_ID,
        action: "ARBITRAGE",
        reasonCode: "PROPOSED",
        buyChainId: c.buyChainId,
        sellChainId: c.sellChainId,
        quoteIn: c.quoteIn,
        expectedStockOut: c.expectedStockOut,
        expectedQuoteOut: c.expectedQuoteOut,
        expectedGross: c.expectedGross,
        waitUntil: null,
        rationale: `${pick.choice.reasonCode}: ${pick.choice.rationale}`,
        confidence: null,
        contextUsed: context,
        diagnostics: { candidateId: c.id, candidatesHash: pick.hash, model: pick.reply.model },
      };
    },
  };
}

function agreesWith(base: Proposal, p: Pick | null): boolean {
  if (p === null) return base.action !== "ARBITRAGE";
  if (p.kind === "WAIT") return base.action !== "ARBITRAGE";
  return base.action === "ARBITRAGE" && base.buyChainId === p.cand.buyChainId && base.sellChainId === p.cand.sellChainId;
}
