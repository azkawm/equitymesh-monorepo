import type { Policy } from "../config/policy";
import { computeCosts, legFeeWei, type Costs, type LegGas } from "../math/costs";
import type { MarketSnapshot, VenueSnapshot } from "../monitor/types";
import type { Proposal, QuoteFn } from "../strategy/types";
import { pct, price, stock as fmtStock, quote as fmtQuote, eth as fmtEth } from "../util/format";

/**
 * Risk engine: port of ForkArbBase._riskEngine + _hookChecks. Fixed policy, independent
 * re-quote of both legs, fresh hook reads. Never trusts the proposal's expected amounts.
 * Check order (= first failing reason code) matches the fork tests.
 */

export interface RiskCheck {
  code: string; // reject code if this check fails
  name: string;
  pass: boolean;
  value: string | null;
  limit: string | null;
  detail: string;
}

export interface HookState {
  paused: boolean;
  maxQuotePerSwap: bigint;
  maxStockPerSwap: bigint;
}

export interface RiskVerdict {
  approved: boolean;
  reasonCode: string; // "APPROVED" or the first failing check's code
  checks: RiskCheck[];
  buyChainId: number;
  sellChainId: number;
  quoteIn: bigint;
  quotedStockOut: bigint;
  quotedQuoteOut: bigint;
  estimated: Costs;
  /** Gas assumptions used, reused by the executor for realized-net estimates. */
  buyGas: LegGas;
  sellGas: LegGas;
  decidedAt: number; // ms epoch, for the freshness gate
}

export interface RiskDeps {
  quote: QuoteFn;
  readHookState: (chainId: number) => Promise<HookState>;
  now?: () => number;
}

/** ETH must cover this many estimated swap fees on each leg's chain. */
const GAS_BUFFER_MULTIPLE = 3n;

export function estimatedLegGas(v: VenueSnapshot): LegGas {
  return {
    gasUnits: v.gas.swapGasUnits,
    gasPriceWei: v.gas.gasPriceWei,
    l1FeeWei: v.gas.l1FeeWeiPerSwap ?? 0n,
    ethPriceE8: v.oracle.ethPriceE8,
  };
}

const within = (amount: bigint, max: bigint) => max === 0n || amount <= max;

export async function evaluateProposal(
  proposal: Proposal,
  market: MarketSnapshot,
  policy: Readonly<Policy>,
  deps: RiskDeps,
): Promise<RiskVerdict> {
  if (proposal.action !== "ARBITRAGE" || proposal.quoteIn === null || proposal.buyChainId === null || proposal.sellChainId === null) {
    throw new Error("risk engine only evaluates ARBITRAGE proposals with a route and size");
  }
  const buy = market.venues.find((v) => v.chainId === proposal.buyChainId);
  const sell = market.venues.find((v) => v.chainId === proposal.sellChainId);
  if (!buy || !sell) throw new Error("proposal references a venue missing from the snapshot");
  const quoteIn = proposal.quoteIn;

  // Independent re-quote + fresh hook state, in parallel where possible.
  const [quotedStockOut, buyHook, sellHook] = await Promise.all([
    deps.quote(buy.chainId, true, quoteIn),
    deps.readHookState(buy.chainId),
    deps.readHookState(sell.chainId),
  ]);
  const quotedQuoteOut = await deps.quote(sell.chainId, false, quotedStockOut);

  const buyGas = estimatedLegGas(buy);
  const sellGas = estimatedLegGas(sell);
  const estimated = computeCosts({
    quoteIn,
    stockOut: quotedStockOut,
    quoteOut: quotedQuoteOut,
    buyMidE8: buy.midPriceE8,
    sellMidE8: sell.midPriceE8,
    buyLpFee: buy.lpFee,
    sellLpFee: sell.lpFee,
    buyGas,
    sellGas,
    rebalanceReserveBps: policy.rebalanceReserveBps,
  });

  const checks: RiskCheck[] = [];

  const age = Math.max(buy.oracle.ageSec, sell.oracle.ageSec);
  checks.push({
    code: "ORACLE_STALE",
    name: "Oracle freshness",
    pass: age <= policy.maxOracleAgeSec,
    value: String(age),
    limit: String(policy.maxOracleAgeSec),
    detail: `max age ${age}s (limit ${policy.maxOracleAgeSec}s)`,
  });

  const dev = Math.max(Math.abs(buy.deviationBps), Math.abs(sell.deviationBps));
  checks.push({
    code: "POOL_ORACLE_DEVIATION",
    name: "Pool vs oracle deviation",
    pass: dev <= policy.maxPoolOracleDeviationBps,
    value: String(dev),
    limit: String(policy.maxPoolOracleDeviationBps),
    detail: `max ${pct(dev).slice(1)} (limit ${pct(policy.maxPoolOracleDeviationBps).slice(1)}); ${buy.name} ${price(buy.midPriceE8)}, ${sell.name} ${price(sell.midPriceE8)}`,
  });

  checks.push({
    code: "SIZE_ABOVE_MAX",
    name: "Max notional",
    pass: quoteIn <= policy.maxNotional,
    value: quoteIn.toString(),
    limit: policy.maxNotional.toString(),
    detail: `${fmtQuote(quoteIn)} (limit ${fmtQuote(policy.maxNotional)})`,
  });

  const buyEthNeed = legFeeWei(buyGas) * GAS_BUFFER_MULTIPLE;
  const sellEthNeed = legFeeWei(sellGas) * GAS_BUFFER_MULTIPLE;
  const inventoryOk =
    buy.bot.quote >= quoteIn && sell.bot.stock >= quotedStockOut && buy.bot.eth >= buyEthNeed && sell.bot.eth >= sellEthNeed;
  checks.push({
    code: "INSUFFICIENT_INVENTORY",
    name: "Inventory available",
    pass: inventoryOk,
    value: null,
    limit: null,
    detail: `${fmtQuote(buy.bot.quote)} + ${fmtEth(buy.bot.eth)} on ${buy.name} | ${fmtStock(sell.bot.stock, market.stockSymbol)} + ${fmtEth(sell.bot.eth)} on ${sell.name}`,
  });

  checks.push({
    code: "VENUE_PAUSED",
    name: "Venues not paused (hook)",
    pass: !buyHook.paused && !sellHook.paused,
    value: null,
    limit: null,
    detail: `${buy.name} ${buyHook.paused ? "PAUSED" : "live"} | ${sell.name} ${sellHook.paused ? "PAUSED" : "live"}`,
  });

  const limitsOk =
    within(quoteIn, buyHook.maxQuotePerSwap) &&
    within(quotedStockOut, buyHook.maxStockPerSwap) &&
    within(quotedStockOut, sellHook.maxStockPerSwap) &&
    within(quotedQuoteOut, sellHook.maxQuotePerSwap);
  checks.push({
    code: "HOOK_LIMIT_EXCEEDED",
    name: "Within hook swap limits",
    pass: limitsOk,
    value: null,
    limit: null,
    detail: `buy cap ${fmtQuote(buyHook.maxQuotePerSwap)} / ${fmtStock(buyHook.maxStockPerSwap, market.stockSymbol)}; sell cap ${fmtStock(sellHook.maxStockPerSwap, market.stockSymbol)} / ${fmtQuote(sellHook.maxQuotePerSwap)}`,
  });

  checks.push({
    code: "NO_GROSS_EDGE",
    name: "Gross edge after LP fees",
    pass: estimated.gross > 0n,
    value: estimated.gross.toString(),
    limit: "0",
    detail: `${fmtQuote(estimated.gross)}`,
  });

  checks.push({
    code: "NET_PROFIT_BELOW_MINIMUM",
    name: "Net profit >= minimum",
    pass: estimated.net >= policy.minNetProfit,
    value: estimated.net.toString(),
    limit: policy.minNetProfit.toString(),
    detail: `${fmtQuote(estimated.net)} (min ${fmtQuote(policy.minNetProfit)})`,
  });

  const firstFail = checks.find((c) => !c.pass);
  return {
    approved: !firstFail,
    reasonCode: firstFail?.code ?? "APPROVED",
    checks,
    buyChainId: buy.chainId,
    sellChainId: sell.chainId,
    quoteIn,
    quotedStockOut,
    quotedQuoteOut,
    estimated,
    buyGas,
    sellGas,
    decidedAt: (deps.now ?? Date.now)(),
  };
}
