// Formatting for the log's raw-unit strings. BigInt throughout, so amounts never
// pass through a float before they reach the screen.

const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/** "123456789" with 6 decimals and 2 shown -> "123.45" (truncated, not rounded). */
export function units(raw: string | null, decimals: number, shown = 2): string {
  if (raw === null) return "n/a";
  const v = BigInt(raw);
  const neg = v < 0n;
  const abs = neg ? -v : v;
  const base = 10n ** BigInt(decimals);
  const whole = group((abs / base).toString());
  const frac = (abs % base).toString().padStart(decimals, "0").slice(0, shown);
  return `${neg ? "−" : ""}${whole}${shown > 0 ? `.${frac}` : ""}`;
}

/** Quote amount with symbol, signed when asked: "+1.24 mUSDT". */
export function quote(raw: string | null, decimals: number, symbol: string, opts: { signed?: boolean; shown?: number } = {}) {
  if (raw === null) return "n/a";
  const s = units(raw, decimals, opts.shown ?? 2);
  const sign = opts.signed && BigInt(raw) > 0n ? "+" : "";
  return `${sign}${s} ${symbol}`;
}

/** *E8 price string -> "180.42". */
export const priceE8 = (raw: string | null) => units(raw, 8, 2);

/** Basis points -> "1.25%". */
export const bps = (v: number | null) => (v === null ? "n/a" : `${(v / 100).toFixed(2)}%`);

export const ms = (v: number | null) => (v === null ? "n/a" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${v} ms`);

/** ISO time -> "15:03:12 UTC". */
export const timeUtc = (iso: string) => `${iso.slice(11, 19)} UTC`;

/** ISO time -> "2026-12-04 15:03 UTC". */
export const dateTimeUtc = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

export const shortHex = (hex: string, head = 6, tail = 4) => `${hex.slice(0, head + 2)}…${hex.slice(-tail)}`;

/** A 0..1 rate as a percent, truncated to one decimal so it never rounds up to 100% (0.9952 -> "99.5%"). */
export const rate = (r: number | null) => (r === null ? "n/a" : `${Math.floor(r * 1000) / 10}%`);

export const pct = (part: number, whole: number) => (whole === 0 ? "n/a" : `${Math.round((part / whole) * 100)}%`);

// docs/API.md "Conventions": quote amounts are mUSDT with 6 decimals, stock amounts 18.
export const QUOTE = { decimals: 6, symbol: "mUSDT" } as const;
export const STOCK_DECIMALS = 18;

/** Quote raw units -> "1,234.56 mUSDT" (signed: "+…"). */
export const usdt = (raw: string | null, signed = false) => quote(raw, QUOTE.decimals, QUOTE.symbol, { signed });

/** Seconds -> "12s ago" / "4m ago" / "3h ago" / "2d ago". */
export function ago(sec: number | null): string {
  if (sec === null) return "n/a";
  if (sec < 60) return `${sec}s ago`;
  if (sec < 3600) return `${Math.floor(sec / 60)}m ago`;
  if (sec < 86_400) return `${Math.floor(sec / 3600)}h ago`;
  return `${Math.floor(sec / 86_400)}d ago`;
}

/** ISO time -> seconds before now (never negative). */
export const ageSec = (iso: string, now = Date.now()) => Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
