import { z } from "zod";
import { PRICE_DECIMALS } from "../config/assets";

/**
 * Reference stock price from the price API, one GET per ticker:
 *   GET <PRICE_API_BASE_URL>/NVDA
 *   {"baseAsset":"NVDA","quoteAsset":"USD","spotPrice":"181.30","oraclePrice":"181.2540000000",
 *    "oracleType":"SMA","oraclePeriod":"5m","oracleWindow":200,"oracleCalculationTime":1796326800000,
 *    "nextUpdate":1796327110244,"time":1796327050244}
 *
 * Same response format as the TorontoX oracle API (docs/PRICE_API.md). The bot uses `oraclePrice`
 * (5-minute SMA) as the reference price for the risk engine's freshness and pool-vs-reference
 * checks. Prices are decimal strings and are converted to the 8-decimal on-chain format with
 * integer math only (never through a float).
 */

export interface ReferencePrice {
  /** Quote currency (USD) per stock token, 8 decimals (same format as MockOracle). */
  priceE8: bigint;
  /** When the API computed the price (unix seconds). */
  calculatedAt: bigint;
  /** The exact string the API returned, for the log. */
  raw: string;
}

export type PriceSource = () => Promise<ReferencePrice>;

const decimalString = z.string().regex(/^\d+(\.\d+)?$/, "must be a plain decimal string");
const msTimestamp = z.number().int().positive();

const responseSchema = z.object({
  baseAsset: z.string(),
  quoteAsset: z.string(),
  oraclePrice: decimalString,
  oracleCalculationTime: msTimestamp,
});

/**
 * "181.2540000000" -> 18125400000n (8 decimals). Digits beyond 8 decimals are rounded half up.
 * Throws on anything that is not a plain non-negative decimal.
 */
export function decimalToE8(value: string, decimals: number = PRICE_DECIMALS): bigint {
  if (!/^\d+(\.\d+)?$/.test(value)) throw new Error(`not a plain decimal: "${value}"`);
  const [whole, frac = ""] = value.split(".") as [string, string?];
  const kept = frac.slice(0, decimals).padEnd(decimals, "0");
  let result = BigInt(whole) * 10n ** BigInt(decimals) + BigInt(kept || "0");
  const next = frac.charAt(decimals);
  if (next !== "" && Number(next) >= 5) result += 1n;
  return result;
}

/** Validates one API response and converts it. Throws with a readable reason when anything is off. */
export function parsePriceResponse(body: unknown, expected: { baseAsset: string; quoteAsset: string }): ReferencePrice {
  const parsed = responseSchema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`unexpected price API response: ${issue ? `${issue.path.join(".") || "body"} ${issue.message}` : "invalid"}`);
  }
  const r = parsed.data;
  if (r.baseAsset !== expected.baseAsset || r.quoteAsset !== expected.quoteAsset) {
    throw new Error(
      `price API returned ${r.baseAsset}/${r.quoteAsset}, expected ${expected.baseAsset}/${expected.quoteAsset}`,
    );
  }
  const priceE8 = decimalToE8(r.oraclePrice);
  if (priceE8 <= 0n) throw new Error(`price API returned a non-positive price: ${r.oraclePrice}`);
  return { priceE8, calculatedAt: BigInt(Math.floor(r.oracleCalculationTime / 1000)), raw: r.oraclePrice };
}

export interface PriceApiOptions {
  /** e.g. https://example.com/api/v1/oracle (no trailing ticker) */
  baseUrl: string;
  /** Price API key, e.g. "NVDA"; must come back as `baseAsset`. */
  ticker: string;
  /** Expected `quoteAsset`, e.g. "USD". */
  quoteAsset: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

export function priceUrl(baseUrl: string, ticker: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/${encodeURIComponent(ticker)}`;
}

/** A PriceSource for one ticker that GETs the API once per call. */
export function apiPriceSource(opts: PriceApiOptions): PriceSource {
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const url = priceUrl(opts.baseUrl, opts.ticker);
  return async () => {
    const res = await fetchFn(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`price API HTTP ${res.status} for ${opts.ticker}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new Error(`price API returned non-JSON for ${opts.ticker}`);
    }
    return parsePriceResponse(body, { baseAsset: opts.ticker, quoteAsset: opts.quoteAsset });
  };
}
