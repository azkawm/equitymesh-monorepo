import { parseUnits } from "viem";
import { QUOTE_DECIMALS } from "./assets";
import type { Env } from "./env";

/**
 * Fixed risk + execution policy (BOT_SPEC.md section 6). All amounts in raw token units
 * (quote = mUSDT, 6 decimals; stock = 18 decimals).
 * Strategies (baseline or AI) can read this but never change it.
 */
export interface Policy {
  minNetProfit: bigint;
  maxNotional: bigint;
  maxOracleAgeSec: number;
  maxPoolOracleDeviationBps: number;
  maxSlippageBps: number;
  rebalanceReserveBps: number;
  deadlineSec: number;
  approvalMaxAgeSec: number;
  maxRetryLoss: bigint;
  maxDailyLoss: bigint;
  maxConsecutiveFailed: number;
  minInventoryQuote: bigint;
  /** Per stock and chain, valued at the reference price (quote raw). */
  minInventoryStockValue: bigint;
}

export function policyFromEnv(env: Env): Policy {
  const quote = (v: string) => parseUnits(v, QUOTE_DECIMALS);
  return {
    minNetProfit: quote(env.MIN_NET_PROFIT),
    maxNotional: quote(env.MAX_NOTIONAL),
    // the API updates every minute, the on-chain mock oracle only when someone refreshes it
    maxOracleAgeSec: env.PRICE_SOURCE === "api" ? env.MAX_API_PRICE_AGE_SEC : env.MAX_ORACLE_AGE_SEC,
    maxPoolOracleDeviationBps: env.MAX_POOL_ORACLE_DEVIATION_BPS,
    maxSlippageBps: env.MAX_SLIPPAGE_BPS,
    rebalanceReserveBps: env.REBALANCE_RESERVE_BPS,
    deadlineSec: env.DEADLINE_SEC,
    approvalMaxAgeSec: env.APPROVAL_MAX_AGE_SEC,
    maxRetryLoss: quote(env.MAX_RETRY_LOSS),
    maxDailyLoss: quote(env.MAX_DAILY_LOSS),
    maxConsecutiveFailed: env.MAX_CONSECUTIVE_FAILED,
    minInventoryQuote: quote(env.MIN_INVENTORY_QUOTE),
    minInventoryStockValue: quote(env.MIN_INVENTORY_STOCK_VALUE),
  };
}
