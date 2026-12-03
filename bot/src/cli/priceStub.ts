/**
 * Local stand-in for the price API until the real one is live. Serves the same response format
 * (docs/PRICE_API.md) from a JSON file of prices, so the bot's real HTTP path is exercised.
 *
 *   npm run price-stub                     serves http://127.0.0.1:8787/api/v1/oracle/<TICKER>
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
  if (req.method !== "GET" || !url.pathname.startsWith(PREFIX)) return send(404, { error: "not_found" });
  const ticker = decodeURIComponent(url.pathname.slice(PREFIX.length));

  let prices: Record<string, string>;
  try {
    prices = loadPrices().prices;
  } catch (err) {
    return send(503, { error: "price_unavailable", detail: (err as Error).message });
  }
  const price = prices[ticker];
  if (price === undefined) return send(404, { error: "unknown_asset" });

  const now = Date.now();
  const minute = now - (now % 60_000);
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
  console.log(`price stub on http://127.0.0.1:${PORT}${PREFIX}<TICKER>  (prices from ${path.basename(file)}, re-read per request)`);
  for (const [t, p] of Object.entries(prices)) console.log(`  ${t.padEnd(6)} ${p} USD`);
});
