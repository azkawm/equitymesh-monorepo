/**
 * Local stand-in for the price API until the real one is live. Serves both formats the bot reads
 * (docs/PRICE_API.md) from a JSON file of prices, so the bot's real HTTP path is exercised:
 *
 *   npm run price-stub
 *     equity-oracle  http://127.0.0.1:8787/api/v1/prices/symbol/NASDAQ/<TICKER>
 *                    (bot: PRICE_API_BASE_URL=http://127.0.0.1:8787)
 *     torontox       http://127.0.0.1:8787/api/v1/oracle/<TICKER>
 *                    (bot: PRICE_API_FORMAT=torontox, default base URL)
 *   PRICE_STUB_PORT=9000 npm run price-stub
 *
 * Prices come from bot/price-stub.json ({"NVDA": "181.25", ...}), else price-stub.example.json.
 * The file is re-read on every request: edit it to move the reference price while the bot runs.
 * Unknown ticker -> 404 {"error":"unknown_asset"}. The calculation time is the current minute, so
 * the price is always fresh. Binds to 127.0.0.1 only. Never used in production.
 */
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { BOT_ROOT } from "../config/paths";

const PORT = Number(process.env.PRICE_STUB_PORT ?? 8787);
const PREFIX = "/api/v1/oracle/";
const EQUITY_PREFIX = "/api/v1/prices/symbol/";
const FILES = [path.join(BOT_ROOT, "price-stub.json"), path.join(BOT_ROOT, "price-stub.example.json")];

function loadPrices(): { file: string; prices: Record<string, string> } {
  const file = FILES.find((f) => existsSync(f));
  if (!file) throw new Error(`no price file (${FILES.map((f) => path.basename(f)).join(" or ")})`);
  const raw = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  const prices: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (k.startsWith("_")) continue; // comments
    if (typeof v !== "string" || !/^\d+(\.\d+)?$/.test(v)) throw new Error(`${path.basename(file)}: ${k} must be a decimal string, e.g. "181.25"`);
    prices[k] = v;
  }
  return { file, prices };
}

const server = createServer((req, res) => {
  const send = (status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const url = new URL(req.url ?? "/", "http://localhost");
  const equity = url.pathname.startsWith(EQUITY_PREFIX);
  if (req.method !== "GET" || !(equity || url.pathname.startsWith(PREFIX))) return send(404, { error: "not_found" });
  const rest = decodeURIComponent(url.pathname.slice(equity ? EQUITY_PREFIX.length : PREFIX.length));
  const [exchange, ticker] = equity ? (rest.split("/") as [string, string?]) : ["NASDAQ", rest];
  if (!ticker) return send(404, { error: "not_found" });

  let prices: Record<string, string>;
  try {
    prices = loadPrices().prices;
  } catch (err) {
    return send(503, { error: "price_unavailable", detail: (err as Error).message });
  }
  const price = prices[ticker];
  if (price === undefined) return send(404, equity ? { error: "Price not available" } : { error: "unknown_asset" });

  const now = Date.now();
  const minute = now - (now % 60_000);
  if (equity) {
    // same fields as the feed's latest-observation row; price is USD with 8 decimals
    const [whole, frac = ""] = price.split(".") as [string, string?];
    return send(200, {
      snapshot_id: Math.floor(minute / 60_000),
      asset_id: null,
      price: (BigInt(whole) * 100_000_000n + BigInt(frac.slice(0, 8).padEnd(8, "0"))).toString(),
      observed_at: Math.floor(minute / 1000),
      market_open: 1,
      source: "price-stub",
      created_at: Math.floor(now / 1000),
      symbol: ticker,
      exchange,
      name: ticker,
      active: 1,
    });
  }
  send(200, {
    baseAsset: ticker,
    quoteAsset: "USD",
    spotPrice: price,
    oraclePrice: price,
    oracleType: "SMA",
    oraclePeriod: "5m",
    oracleWindow: 200,
    oracleCalculationTime: minute,
    nextUpdate: minute + 60_000,
    time: now,
  });
});

server.listen(PORT, "127.0.0.1", () => {
  const { file, prices } = loadPrices();
  console.log(`price stub on http://127.0.0.1:${PORT}  (prices from ${path.basename(file)}, re-read per request)`);
  console.log(`  equity-oracle  ${EQUITY_PREFIX}NASDAQ/<TICKER>   torontox  ${PREFIX}<TICKER>`);
  for (const [t, p] of Object.entries(prices)) console.log(`  ${t.padEnd(6)} ${p} USD`);
});
