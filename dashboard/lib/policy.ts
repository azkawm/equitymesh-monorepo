// The bot's default risk policy, copied from bot/src/config/env.ts (zod defaults).
// Read-only here; operators change it through the bot's environment, never the UI.
// TODO(integration): read the running bot's effective policy instead of the defaults.
export const POLICY_DEFAULTS: { key: string; label: string; value: string; note?: string }[] = [
  { key: "MIN_NET_PROFIT", label: "Minimum net profit", value: "1 mUSDT" },
  { key: "MAX_NOTIONAL", label: "Maximum notional per trade", value: "20,000 mUSDT" },
  { key: "MAX_API_PRICE_AGE_SEC", label: "Reference age limit (price API)", value: "600 s", note: "3,600 s when PRICE_SOURCE=onchain" },
  { key: "MAX_POOL_ORACLE_DEVIATION_BPS", label: "Pool vs reference deviation", value: "10.00%" },
  { key: "MAX_SLIPPAGE_BPS", label: "Slippage (min-out vs fresh quote)", value: "0.50%" },
  { key: "REBALANCE_RESERVE_BPS", label: "Rebalance reserve", value: "0.10%" },
  { key: "DEADLINE_SEC", label: "Transaction deadline", value: "120 s" },
  { key: "MAX_RETRY_LOSS", label: "Maximum loss on a retry", value: "5 mUSDT" },
  { key: "MAX_DAILY_LOSS", label: "Daily loss limit (opens breaker)", value: "25 mUSDT" },
  { key: "MAX_CONSECUTIVE_FAILED", label: "Consecutive failures (opens breaker)", value: "3" },
];
