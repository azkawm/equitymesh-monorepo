// Data for the Overview's mesh hero: one entry per stock, built from /api/markets and /api/trades.
// Pure, so the layout math and the "last trade" pick are unit tested.
import type { MarketLatest, TradeItem } from "./api/types";
import { ago, ageSec } from "./format";

/** The rail spans the reference price +/- this much at most; dots beyond it stop at the edge. */
export const MESH_RANGE_BPS = 500;
/** Ranges the rail can take; the smallest that fits every pool is used, the same for all cards. */
const RANGE_STEPS = [100, 200, 300, 500];

/** The rail's range (bps): the smallest step that holds every pool's distance from its reference. */
export function meshRange(stocks: MeshStock[]): number {
  const far = Math.max(0, ...stocks.flatMap((s) => s.venues.map((v) => Math.abs(v.devBps ?? 0))));
  return RANGE_STEPS.find((r) => far <= r * 0.8) ?? MESH_RANGE_BPS;
}

export type MeshVenue = { chainId: number; name: string; price: number; devBps: number | null };
export type MeshTrade = {
  cycleId: string;
  buyChainId: number;
  sellChainId: number;
  buyName: string;
  sellName: string;
  /** realized net when settled, else the estimate (mUSDT) */
  net: number | null;
  live: boolean;
  agoText: string;
};
export type MeshStock = {
  ticker: string;
  reference: number | null;
  gapBps: number | null;
  /** round-trip LP fees: a gap below this is not worth trading */
  floorBps: number;
  venues: MeshVenue[];
  /** chains the bot could not read this cycle */
  unreadable: string[];
  lastTrade: MeshTrade | null;
};

/** Horizontal position on the rail, 0..100 (50 = at the reference). */
export function lanePercent(devBps: number | null, range = MESH_RANGE_BPS): number {
  if (devBps === null) return 50;
  const clamped = Math.max(-range, Math.min(range, devBps));
  return 50 + (clamped / range) * 50;
}

const e8 = (raw: string) => Number(BigInt(raw)) / 1e8;
const usdt = (raw: string | null) => (raw === null ? null : Number(BigInt(raw)) / 1e6);
const short = (name: string) => (name === "Sepolia" ? name : name.replace(/ (Sepolia|Testnet)$/, ""));

export function buildMeshStocks(markets: MarketLatest[], trades: TradeItem[], now = Date.now()): MeshStock[] {
  return markets.map((m) => {
    const v = m.view;
    const reference = v.reference ? e8(v.reference.stockPriceE8) : null;
    const venues = v.venues.map((x): MeshVenue => {
      const price = e8(x.midPriceE8);
      // the bot's own deviation when it has a reference; else nothing to compare with
      return { chainId: x.chainId, name: x.name, price, devBps: reference === null ? null : (x.deviationBps ?? Math.round(((price - reference) / reference) * 10_000)) };
    });
    const names = new Map(venues.map((x) => [x.chainId, short(x.name)]));
    const t = trades.find((x) => x.ticker === m.ticker && x.buyChainId !== null && x.sellChainId !== null && ["EXECUTED", "SIMULATED", "PARTIAL"].includes(x.outcome));
    const lpFee = v.venues[0]?.lpFee ?? 3000;
    return {
      ticker: m.ticker,
      reference,
      gapBps: v.gapBps,
      floorBps: (lpFee / 10_000) * 2 * 100,
      venues,
      unreadable: v.errors.map((e) => short(e.name)),
      lastTrade: t
        ? {
            cycleId: t.cycleId,
            buyChainId: t.buyChainId!,
            sellChainId: t.sellChainId!,
            buyName: names.get(t.buyChainId!) ?? `chain ${t.buyChainId}`,
            sellName: names.get(t.sellChainId!) ?? `chain ${t.sellChainId}`,
            net: usdt(t.actualNet ?? t.estimatedNet),
            live: t.mode === "LIVE",
            agoText: ago(ageSec(t.startedAt, now)),
          }
        : null,
    };
  });
}

/** One line of the activity tape, from an indexed swap. */
export type TapeItem = { key: string; who: "bot" | "noise" | "other"; text: string; detail: string; agoText: string; href: string | null; chainId: number };

export function buildTape(
  swaps: { chainId: number; chainName: string; txHash: string; logIndex: number; time: string; ticker: string; side: "BUY" | "SELL"; trader?: string | null; traderLabel: "bot" | "noise" | "other"; quoteAmount: string; priceE8: string; explorerUrl: string | null }[],
  now = Date.now(),
  /** lower-case wallet address -> ENS name (from the fleet in ENS): the trader is shown by its name */
  names: Record<string, string> = {},
): TapeItem[] {
  return swaps.map((s) => {
    const chain = short(s.chainName);
    const amount = `${(Number(BigInt(s.quoteAmount)) / 1e6).toLocaleString("en-US", { maximumFractionDigits: 0 })} mUSDT`;
    const price = e8(s.priceE8).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const ens = s.trader ? names[s.trader.toLowerCase()] : undefined;
    const text =
      s.traderLabel === "noise"
        ? `${ens ?? "Noise"} pushed ${s.ticker} ${s.side === "BUY" ? "up" : "down"} on ${chain}`
        : `${ens ?? (s.traderLabel === "bot" ? "Bot" : "Someone")} ${s.side === "BUY" ? "bought" : "sold"} ${s.ticker} on ${chain}`;
    return { key: `${s.chainId}-${s.txHash}-${s.logIndex}`, who: s.traderLabel, text, detail: `${amount} · pool now ${price}`, agoText: ago(ageSec(s.time, now)), href: s.explorerUrl, chainId: s.chainId };
  });
}
