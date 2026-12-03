import type { BreakerState } from "../breaker/breaker";
import type { CycleResult } from "../cycle";
import type { LegResult } from "../executor/executor";
import { gapBps } from "../math/price";
import { padLeft, padRight, pct, price, quote, quoteSymbol, signedQuote, stock, units } from "../util/format";

/** Human-readable cycle report (same structure as the Foundry fork-test logs). */

const LINE = "-".repeat(78);
const kv = (k: string, v: string) => console.log(`  ${padRight(k, 26)}${v}`);
const row = (k: string, a: string, b: string) => console.log(`  ${padRight(k, 30)}${padLeft(a, 18)}${padLeft(b, 18)}`);
const name = (r: CycleResult, id: number | null) => r.snapshot?.venues.find((v) => v.chainId === id)?.name ?? String(id);

export function printCycle(r: CycleResult, cycleId: string, breaker: Readonly<BreakerState>, verbose = true): void {
  console.log("");
  console.log(`=== cycle ${cycleId.slice(0, 8)} | ${r.mode} | ${r.strategyId} | ${r.startedAt.toISOString()} ===`);

  const s = r.snapshot;
  if (r.session) kv("US market", `${r.session.state} (${r.session.reason}) | New York ${r.session.nyDate} ${r.session.nyTime}`);
  const markets = r.snapshots.length > 0 ? r.snapshots : s ? [s] : [];
  for (const m of markets) {
    const e = r.evaluations.find((x) => x.ticker === m.ticker);
    const status = e ? ` | ${e.status} (${e.reasonCode})` : "";
    console.log(`  [${m.ticker}] gap ${m.gapBps === null ? "n/a" : pct(m.gapBps)}${status}${m.priceError ? ` | price API: ${m.priceError}` : ""}`);
    for (const v of m.venues) {
      kv(`    ${v.name}`, `${price(v.midPriceE8)} (${pct(v.deviationBps)} vs ${v.oracle.source === "api" ? "API" : "oracle"}, age ${v.oracle.ageSec}s) hook ${v.hook.paused ? "PAUSED" : "live"}`);
    }
  }

  const p = r.proposal;
  if (p && (verbose || p.action === "ARBITRAGE")) {
    console.log(LINE);
    kv("proposal", `${r.ticker ?? ""} ${p.action} (${p.reasonCode})`);
    if (p.action === "ARBITRAGE") {
      kv("route", `buy ${name(r, p.buyChainId)} -> sell ${name(r, p.sellChainId)}`);
      if (p.quoteIn !== null) kv("size", quote(p.quoteIn));
      if (p.expectedGross !== null) kv("quoted gross", `${signedQuote(p.expectedGross)} ${quoteSymbol()}`);
      if (p.diagnostics.localStockOut) {
        const diff = BigInt(p.diagnostics.quotedStockOut!) - BigInt(p.diagnostics.localStockOut);
        kv("local model vs quoter", `stock out differs by ${diff} raw units`);
      }
    }
    if (p.rationale) kv("rationale", p.rationale);
  }

  const v = r.verdict;
  if (v) {
    console.log(LINE);
    for (const c of v.checks) console.log(`  ${c.pass ? "[PASS]" : "[FAIL]"} ${padRight(c.name, 26)} ${c.detail}`);
    console.log(LINE);
    const e = v.estimated;
    const a = r.execution?.actual ?? null;
    const col = (x: bigint | undefined | null) => (x === undefined || x === null ? "-" : signedQuote(x));
    const neg = (x: bigint | undefined | null) => (x === undefined || x === null ? null : -x);
    row(`(${quoteSymbol()})`, "ESTIMATED", "ACTUAL");
    row("mid-price edge", col(e.midEdge), col(a?.midEdge));
    row("  - LP fee buy", col(-e.lpFeeBuy), col(neg(a?.lpFeeBuy)));
    row("  - LP fee sell", col(-e.lpFeeSell), col(neg(a?.lpFeeSell)));
    row("  - price impact", col(-e.priceImpact), col(neg(a?.priceImpact)));
    row("= gross", col(e.gross), col(a?.gross));
    row("  - gas buy (incl. L1)", col(-e.gasBuy), col(neg(a?.gasBuy)));
    row("  - gas sell (incl. L1)", col(-e.gasSell), col(neg(a?.gasSell)));
    row("  - rebalance reserve", col(-e.rebalanceReserve), col(neg(a?.rebalanceReserve)));
    row("= NET", col(e.net), col(a?.net));
  }

  const x = r.execution;
  if (x && x.legs.length > 0) {
    console.log(LINE);
    for (const l of x.legs) printLeg(r, l);
    if (r.postSnapshot && v) {
      const buy = r.postSnapshot.venues.find((y) => y.chainId === v.buyChainId);
      const sell = r.postSnapshot.venues.find((y) => y.chainId === v.sellChainId);
      if (buy && sell && s?.gapBps !== null && s?.gapBps !== undefined) {
        kv("gap before -> after", `${pct(s.gapBps)} -> ${pct(gapBps(buy.midPriceE8, sell.midPriceE8))}`);
      }
    }
  }

  console.log(LINE);
  kv("OUTCOME", `${r.outcome} (${r.reasonCode})${r.ticker ? ` | ${r.ticker}` : ""}`);
  const t = r.timings;
  kv("timings", `monitor ${t.monitorMs}ms | strategy + risk (all stocks) ${t.strategyMs}ms | exec ${t.executionMs ?? "-"}ms`);
  kv("breaker", breaker.open ? `OPEN (${breaker.reason}) ${breaker.detail ?? ""}` : "closed");
  for (const e of r.errors) kv(`error (${e.stage})`, e.message);
}

function printLeg(r: CycleResult, l: LegResult) {
  const isBuy = l.side === "BUY";
  const sym = r.snapshot?.stockSymbol;
  const fmtOut = (x: bigint) => (isBuy ? stock(x, sym) : quote(x));
  const out = l.amountOut ?? l.simulatedAmountOut;
  kv(`${l.side} #${l.attempt} ${name(r, l.chainId)}`, `${l.status}  ${isBuy ? quote(l.amountIn) : stock(l.amountIn, sym)} -> ${out === null ? "?" : fmtOut(out)}`);
  kv("", `min-out ${fmtOut(l.minAmountOut)} | quoted ${fmtOut(l.quotedAmountOut)}`);
  if (l.txHash) kv("", `tx ${l.txHash}`);
  if (l.gasUsed !== null) kv("", `gas ${units(l.gasUsed, 0, 0)} | hook events ${l.hookEvents}`);
  if (l.revertReason) kv("", l.revertReason);
}
