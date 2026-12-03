/**
 * Read-only market snapshot of every stock on every venue. Sends no transactions.
 *
 *   npm run snapshot            human-readable tables
 *   npm run snapshot -- --json  raw snapshots as JSON (bigints as strings)
 */
import { makeMarketClients } from "../chain/clients";
import { describeConfig, loadConfig } from "../config";
import { snapshotMarkets } from "../cycle";
import { usMarketSession } from "../market/usSession";
import type { MarketSnapshot, VenueSnapshot } from "../monitor/types";
import { eth, gwei, padLeft, padRight, pct, price, quote, quoteSymbol, setAssetLabels, stock, toJson, units } from "../util/format";
import { stockToQuote, weiToQuote } from "../math/price";

async function main() {
  const config = loadConfig();
  setAssetLabels(config.assets);
  const markets = makeMarketClients(config.chains, config.markets, config.botAccount);
  const snapshots = await snapshotMarkets(config, markets);

  if (process.argv.includes("--json")) {
    console.log(toJson(snapshots));
    return;
  }
  printConfig(config);
  for (const s of snapshots) printSnapshot(s);
  if (snapshots.some((s) => s.errors.length > 0 || s.priceError)) process.exitCode = 1;
}

function printConfig(config: ReturnType<typeof loadConfig>) {
  const c = describeConfig(config);
  const session = usMarketSession(new Date());
  console.log("");
  console.log(" EquityMesh bot | config");
  console.log("-".repeat(96));
  console.log(`  bot          ${c.bot}`);
  console.log(`  mode         ${c.mode}`);
  console.log(`  env files    ${c.envFiles.join(", ") || "(none, shell environment only)"}`);
  console.log(`  stocks       ${c.stocks.join(", ")}`);
  console.log(
    `  price        ${config.env.PRICE_SOURCE === "api" ? `API ${config.env.PRICE_API_BASE_URL}/<TICKER> (${config.env.PRICE_API_QUOTE})` : "on-chain MockOracle"}`,
  );
  console.log(
    `  US market    ${session.state} (${session.reason}), New York ${session.nyDate} ${session.nyTime} | hours ${config.env.MARKET_HOURS === "enforce" ? "enforced" : "NOT enforced"}`,
  );
  for (const v of c.venues) {
    console.log(`  ${padRight(v.name, 18)} chain ${padRight(String(v.chainId), 9)} rpc ${padRight(v.rpcHost, 34)} ${v.stocks.join(", ")}`);
  }
  for (const w of config.warnings) console.log(`  note: ${w}`);
}

function printSnapshot(s: MarketSnapshot) {
  const sym = s.stockSymbol;
  console.log("");
  console.log(` ${s.ticker} (${sym} / ${quoteSymbol()})  ${s.takenAt.toISOString()}  (read in ${s.readMs} ms)`);
  console.log("-".repeat(96));
  if (s.priceError) console.log(`  PRICE API ERROR  ${s.priceError}  (this stock trades nothing until it recovers)`);
  if (s.oracle) {
    console.log(
      `  reference ${padRight(`${s.ticker}/USD`, 12)}${price(s.oracle.stockPriceE8)}   age ${s.oracle.ageSec}s   source ${s.oracle.source === "api" ? "price API (oraclePrice)" : "on-chain MockOracle"}`,
    );
    console.log(`  reference ${padRight("ETH/USD", 12)}${price(s.oracle.ethPriceE8)}   (chain ETH oracle, gas costing)`);
  }

  const cols: [string, number, (v: VenueSnapshot) => string][] = [
    ["Venue", 18, (v) => v.name],
    ["Block", 11, (v) => v.blockNumber.toString()],
    ["Pool mid", 16, (v) => price(v.midPriceE8)],
    ["vs ref", 9, (v) => pct(v.deviationBps)],
    ["Hook", 8, (v) => (v.hook.paused ? "PAUSED" : "live")],
    ["Gas", 15, (v) => gwei(v.gas.gasPriceWei)],
    ["L1 fee/swap", 16, (v) => (v.gas.l1FeeWeiPerSwap === null ? "n/a" : eth(v.gas.l1FeeWeiPerSwap, 9))],
  ];
  console.log("");
  console.log("  " + cols.map(([h, w], i) => (i === 0 ? padRight(h, w) : padLeft(h, w))).join(""));
  for (const v of s.venues) {
    console.log("  " + cols.map(([, w, f], i) => (i === 0 ? padRight(f(v), w) : padLeft(f(v), w))).join(""));
  }

  console.log("");
  for (const v of s.venues) {
    const split =
      v.stock.pendingEffectiveAt === null
        ? "none pending"
        : `PENDING x${units(v.stock.pendingUiMultiplier!, 18, 4)} at ${new Date(Number(v.stock.pendingEffectiveAt) * 1000).toISOString()}`;
    const swapFeeWei = v.gas.swapGasUnits * v.gas.gasPriceWei + (v.gas.l1FeeWeiPerSwap ?? 0n);
    console.log(`  ${v.name}`);
    console.log(`    liquidity        ${v.liquidity}   lpFee ${v.lpFee / 10_000}%   tick ${v.tick}`);
    console.log(`    hook limits      ${quote(v.hook.maxQuotePerSwap)} / ${stock(v.hook.maxStockPerSwap, sym)} per swap`);
    console.log(`    ERC-8056         multiplier x${units(v.stock.uiMultiplier, 18, 4)}, ${split}`);
    console.log(`    swap gas (est.)  ${v.gas.swapGasUnits.toLocaleString("en-US")} units = ${quote(weiToQuote(swapFeeWei, v.oracle.ethPriceE8), 4)} per swap`);
    console.log(
      `    bot inventory    ${quote(v.bot.quote)} | ${stock(v.bot.stock, sym)} (${quote(stockToQuote(v.bot.stock, v.oracle.stockPriceE8))}) | ${eth(v.bot.eth)}`,
    );
  }

  console.log("");
  console.log(`  active venues      ${s.activeChainIds.length} of ${s.venues.length + s.errors.length}`);
  if (s.gapBps === null) {
    console.log("  gap                n/a (fewer than 2 active venues)");
  } else {
    const name = (id: number | null) => s.venues.find((v) => v.chainId === id)?.name ?? "?";
    console.log(`  route              buy ${name(s.cheapestChainId)} -> sell ${name(s.richestChainId)}`);
    console.log(`  gap                ${pct(s.gapBps)}   (round-trip LP fees are 0.60%)`);
  }
  for (const e of s.errors) console.log(`  ERROR ${e.name} (${e.chainId}): ${e.message}`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
