import { PRICE_DECIMALS, QUOTE_DECIMALS, STOCK_DECIMALS, type Assets } from "../config/assets";

/** Formatting for console output. Fixed decimals, thousands separators, truncation (no rounding). */

export function units(value: bigint, decimals: number, shown: number): string {
  const negative = value < 0n;
  const abs = negative ? -value : value;
  const base = 10n ** BigInt(decimals);
  const whole = (abs / base).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  let out = whole;
  if (shown > 0) {
    const frac = (abs % base).toString().padStart(decimals, "0").slice(0, shown).padEnd(shown, "0");
    out = `${whole}.${frac}`;
  }
  return negative ? `-${out}` : out;
}

export function signed(value: bigint, decimals: number, shown: number): string {
  return value < 0n ? units(value, decimals, shown) : `+${units(value, decimals, shown)}`;
}

/** Basis points -> "+1.25%". */
export function pct(bps: number): string {
  const sign = bps < 0 ? "-" : "+";
  return `${sign}${(Math.abs(bps) / 100).toFixed(2)}%`;
}

/**
 * Quote token symbol for display, set once at startup from the deployment files (setAssetLabels).
 * Prices are shown in quote-token units per stock token, e.g. "181.25 mUSDT". Stock amounts take
 * their symbol per call, since several stocks are traded.
 */
let labels = { quote: "QUOTE" };

export function setAssetLabels(a: Pick<Assets, "quoteSymbol">): void {
  labels = { quote: a.quoteSymbol };
}

export const quoteSymbol = () => labels.quote;

export const quote = (raw: bigint, shown = 2) => `${units(raw, QUOTE_DECIMALS, shown)} ${labels.quote}`;
export const signedQuote = (raw: bigint, shown = 2) => signed(raw, QUOTE_DECIMALS, shown);
export const stock = (raw: bigint, symbol = "STOCK", shown = 4) => `${units(raw, STOCK_DECIMALS, shown)} ${symbol}`;
export const price = (e8: bigint) => `${units(e8, PRICE_DECIMALS, 2)} ${labels.quote}`;
export const eth = (wei: bigint, shown = 6) => `${units(wei, 18, shown)} ETH`;
export const gwei = (wei: bigint) => `${units(wei, 9, 4)} gwei`;

export const padRight = (s: string, width: number) => (s.length >= width ? s : s + " ".repeat(width - s.length));
export const padLeft = (s: string, width: number) => (s.length >= width ? s : " ".repeat(width - s.length) + s);

/** JSON.stringify that prints bigint as decimal strings (matches the cycle-log convention). */
export function toJson(value: unknown, space = 2): string {
  return JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v), space);
}
