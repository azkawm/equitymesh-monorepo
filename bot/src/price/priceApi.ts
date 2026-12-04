import { z } from "zod";
import { PRICE_DECIMALS } from "../config/assets";

/**
 * Reference stock price from an HTTP price API, one GET per ticker per cycle. Two response formats:
 *
 * equity-oracle (default): the team's multi-chain price feed (hafidabid/mock-oracle-multichain)
 *   GET <base>/api/v1/prices/symbol/NASDAQ/NVDA
 *   {"snapshot_id":12,"asset_id":"0x..","price":"18012500000","observed_at":1796330000,"market_open":1,
 *    "source":"twelve_data","created_at":1796330004,"symbol":"NVDA","exchange":"NASDAQ","name":"NVIDIA","active":1}
 *   `price` is already USD with 8 decimals; `observed_at` is the provider's observation time (seconds).
 *   Its `market_open` is NOT used: with Finnhub it is always 0. The bot's own US calendar gates trading.
 *
 * torontox: the TorontoX oracle API format (docs/PRICE_API.md), served by the local stub too
 *   GET <base>/NVDA
 *   {"baseAsset":"NVDA","quoteAsset":"USD","oraclePrice":"181.2540000000","oracleCalculationTime":1796326800000,...}
 *
 * Either way the bot gets a price with 8 decimals and the time it was observed, converted with
 * integer math only (never through a float). Any HTTP, format or identity problem throws, and the
 * cycle skips that stock (PRICE_SOURCE_ERROR); stale prices fail the risk engine's freshness check.
 */

export type PriceApiFormat = "equity-oracle" | "torontox";

/** Base URL when PRICE_API_BASE_URL is unset: the feed on the same machine, or the local stub. */
export const DEFAULT_PRICE_API_BASE_URL: Record<PriceApiFormat, string> = {
  "equity-oracle": "http://127.0.0.1:3000",
  torontox: "http://127.0.0.1:8787/api/v1/oracle",
};

export interface ReferencePrice {
  /** Quote currency (USD) per stock token, 8 decimals (same format as MockOracle). */
  priceE8: bigint;
  /** When the price was observed / computed (unix seconds). */
  calculatedAt: bigint;
  /** The price as a decimal string, for the log. */
  raw: string;
  /** Upstream data provider when the API names it (e.g. "finnhub", "twelve_data", "simulation"). */
  provider: string | null;
}

export type PriceSource = () => Promise<ReferencePrice>;

const decimalString = z.string().regex(/^\d+(\.\d+)?$/, "must be a plain decimal string");

/** Rejects millisecond timestamps passed off as seconds (anything after year 5000). */
const MAX_UNIX_SECONDS = 100_000_000_000;

// ---------------------------------------------------------------------------------------------
// torontox format
// ---------------------------------------------------------------------------------------------

const torontoxSchema = z.object({
  baseAsset: z.string(),
  quoteAsset: z.string(),
  oraclePrice: decimalString,
  oracleCalculationTime: z.number().int().positive(),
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

/** 18012500000n -> "180.12500000" */
export function e8ToDecimal(value: bigint, decimals: number = PRICE_DECIMALS): string {
  const scale = 10n ** BigInt(decimals);
  return `${value / scale}.${(value % scale).toString().padStart(decimals, "0")}`;
}

function firstIssue(error: z.ZodError): string {
  const issue = error.issues[0];
  return issue ? `${issue.path.join(".") || "body"} ${issue.message}` : "invalid";
}

/** Validates one torontox-format response and converts it. Throws with a readable reason. */
export function parsePriceResponse(body: unknown, expected: { baseAsset: string; quoteAsset: string }): ReferencePrice {
  const parsed = torontoxSchema.safeParse(body);
  if (!parsed.success) throw new Error(`unexpected price API response: ${firstIssue(parsed.error)}`);
  const r = parsed.data;
  if (r.baseAsset !== expected.baseAsset || r.quoteAsset !== expected.quoteAsset) {
    throw new Error(
      `price API returned ${r.baseAsset}/${r.quoteAsset}, expected ${expected.baseAsset}/${expected.quoteAsset}`,
    );
  }
  const priceE8 = decimalToE8(r.oraclePrice);
  if (priceE8 <= 0n) throw new Error(`price API returned a non-positive price: ${r.oraclePrice}`);
  return { priceE8, calculatedAt: BigInt(Math.floor(r.oracleCalculationTime / 1000)), raw: r.oraclePrice, provider: null };
}

// ---------------------------------------------------------------------------------------------
// equity-oracle format
// ---------------------------------------------------------------------------------------------

const equityOracleSchema = z.object({
  symbol: z.string(),
  exchange: z.string(),
  price: z.string().regex(/^\d+$/, "must be an integer string (USD, 8 decimals)"),
  observed_at: z.number().int().positive().max(MAX_UNIX_SECONDS, "must be unix seconds"),
  source: z.string().nullish(),
  active: z.union([z.number(), z.boolean()]).nullish(),
});

/** Validates one equity-oracle response (latest source observation) and converts it. */
export function parseEquityOracleResponse(body: unknown, expected: { symbol: string; exchange: string }): ReferencePrice {
  const parsed = equityOracleSchema.safeParse(body);
  if (!parsed.success) throw new Error(`unexpected price API response: ${firstIssue(parsed.error)}`);
  const r = parsed.data;
  if (r.symbol !== expected.symbol || r.exchange !== expected.exchange) {
    throw new Error(`price API returned ${r.exchange}:${r.symbol}, expected ${expected.exchange}:${expected.symbol}`);
  }
  if (r.active === 0 || r.active === false) throw new Error(`price feed has ${expected.symbol} disabled`);
  const priceE8 = BigInt(r.price);
  if (priceE8 <= 0n) throw new Error(`price API returned a non-positive price: ${r.price}`);
  return { priceE8, calculatedAt: BigInt(r.observed_at), raw: e8ToDecimal(priceE8), provider: r.source ?? null };
}

// ---------------------------------------------------------------------------------------------
// source
// ---------------------------------------------------------------------------------------------

export interface PriceApiOptions {
  format: PriceApiFormat;
  /** equity-oracle: the server root (http://host:3000); torontox: .../api/v1/oracle (no ticker). */
  baseUrl: string;
  /** e.g. "NVDA"; must come back in the response. */
  ticker: string;
  /** torontox only: expected `quoteAsset`, e.g. "USD". */
  quoteAsset?: string;
  /** equity-oracle only: listing exchange in the feed's asset id, e.g. "NASDAQ". */
  exchange?: string;
  timeoutMs?: number;
  fetchFn?: typeof fetch;
}

const trim = (url: string) => url.replace(/\/+$/, "");

/** torontox: <base>/<TICKER> */
export function priceUrl(baseUrl: string, ticker: string): string {
  return `${trim(baseUrl)}/${encodeURIComponent(ticker)}`;
}

/** equity-oracle: <base>/api/v1/prices/symbol/<EXCHANGE>/<TICKER> */
export function equityOracleUrl(baseUrl: string, exchange: string, ticker: string): string {
  return `${trim(baseUrl)}/api/v1/prices/symbol/${encodeURIComponent(exchange)}/${encodeURIComponent(ticker)}`;
}

/** The URL the bot requests for one ticker, with the ticker replaced by `<TICKER>` for display. */
export function priceUrlPattern(opts: Omit<PriceApiOptions, "ticker">): string {
  return opts.format === "equity-oracle"
    ? `${trim(opts.baseUrl)}/api/v1/prices/symbol/${opts.exchange ?? "NASDAQ"}/<TICKER>`
    : `${trim(opts.baseUrl)}/<TICKER>`;
}

/** A PriceSource for one ticker that GETs the API once per call. */
export function apiPriceSource(opts: PriceApiOptions): PriceSource {
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 5_000;
  const exchange = opts.exchange ?? "NASDAQ";
  const url =
    opts.format === "equity-oracle" ? equityOracleUrl(opts.baseUrl, exchange, opts.ticker) : priceUrl(opts.baseUrl, opts.ticker);
  const parse = (body: unknown) =>
    opts.format === "equity-oracle"
      ? parseEquityOracleResponse(body, { symbol: opts.ticker, exchange })
      : parsePriceResponse(body, { baseAsset: opts.ticker, quoteAsset: opts.quoteAsset ?? "USD" });

  return async () => {
    const res = await fetchFn(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`price API HTTP ${res.status} for ${opts.ticker}`);
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new Error(`price API returned non-JSON for ${opts.ticker}`);
    }
    return parse(body);
  };
}
