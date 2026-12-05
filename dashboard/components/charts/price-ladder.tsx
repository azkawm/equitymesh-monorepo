import { chainName } from "@/lib/server/chains";
import { bps, priceE8 } from "@/lib/format";
import type { CycleRecord } from "@/lib/types/cycle-record";

// Venue prices and the reference on one axis, so the gap the bot traded is visible
// at a glance. Emphasis, not categories: the two traded venues in brand blue, any
// other venue gray (pair validated: ΔE 16+ normal and CVD vs #0d0d0e). Every price
// is printed as a label, so nothing hides behind hover; the venue table above is
// the table view.

type Market = NonNullable<CycleRecord["market"]>;

export function PriceLadder({ market, buyChainId, sellChainId, quoteSymbol }: { market: Market; buyChainId: number | null; sellChainId: number | null; quoteSymbol: string }) {
  const ref = market.oracle ? Number(market.oracle.stockPriceE8) / 1e8 : null;
  const venues = market.venues.map((v) => ({
    chainId: v.chainId,
    price: Number(v.midPriceE8) / 1e8,
    raw: v.midPriceE8,
    role: v.chainId === buyChainId ? "buy" : v.chainId === sellChainId ? "sell" : null,
    paused: v.hook.paused,
  }));
  const all = [...venues.map((v) => v.price), ...(ref !== null ? [ref] : [])];
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const pad = Math.max((hi - lo) * 0.18, hi * 0.0005);
  const at = (p: number) => ((p - (lo - pad)) / (hi + pad - (lo - pad))) * 100;

  // Venues at the same displayed price would draw one dot over the other and stack their labels:
  // they share one dot (blue if either traded) and one label listing every venue at that price.
  const groups: { key: string; price: number; raw: string; members: typeof venues }[] = [];
  for (const v of [...venues].sort((a, b) => a.price - b.price)) {
    const key = priceE8(v.raw);
    const g = groups.find((x) => x.key === key);
    if (g) g.members.push(v);
    else groups.push({ key, price: v.price, raw: v.raw, members: [v] });
  }

  // Two label rows above the axis; a label moves to the second row when it would
  // sit within 34% of the previous one (sized for a 360px phone, where a label is
  // about a quarter of the axis), so neighbors never overlap.
  const row = new Map<string, number>();
  let prev = -Infinity;
  let lastRow = 1;
  for (const g of groups) {
    // three or more venues on one price need the taller upper row (it fits four lines above the dot)
    const r = g.members.length > 2 ? 1 : at(g.price) - prev < 34 ? (lastRow === 0 ? 1 : 0) : 0;
    row.set(g.key, r);
    lastRow = r;
    prev = at(g.price);
  }

  const buy = venues.find((v) => v.role === "buy");
  const sell = venues.find((v) => v.role === "sell");

  return (
    <figure className="m-0 px-4 pb-4 pt-2" aria-label={`Price ladder for ${market.ticker}`}>
      <div className="relative mx-2 h-32">
        {/* traded span: the gap the route crossed */}
        {buy && sell ? (
          <div
            aria-hidden="true"
            className="absolute top-[86px] h-[3px] rounded-full bg-primary/35"
            style={{ left: `${Math.min(at(buy.price), at(sell.price))}%`, width: `${Math.abs(at(sell.price) - at(buy.price))}%` }}
          />
        ) : null}
        <div aria-hidden="true" className="absolute inset-x-0 top-[87px] h-px bg-border" />

        {groups.map((g) => {
          const traded = g.members.some((v) => v.role !== null);
          const r = row.get(g.key) ?? 0;
          const pos = at(g.price);
          // edge labels grow inward from their dot so they never leave the figure
          const anchor = pos < 18 ? "left-[-6px] text-left" : pos > 82 ? "right-[-6px] text-right" : "left-0 -translate-x-1/2 text-center";
          return (
            <div key={g.key} className="absolute top-0 h-full w-0" style={{ left: `${pos}%` }}>
              <div className={`absolute whitespace-nowrap leading-tight ${anchor} ${r === 1 ? "top-0" : "top-9"}`}>
                <p className="font-mono text-xs text-text tabular">{g.key}</p>
                {/* one line per venue, so a shared price keeps its label as narrow as a single one */}
                <p className="text-[11px] text-muted">
                  {g.members.map((v) => {
                    const full = chainName(v.chainId);
                    return (
                      <span key={v.chainId} className="block">
                        {/* phones get the short chain name; the venue table below carries the full one */}
                        <span className="sm:hidden">{full.split(" ")[0]}</span>
                        <span className="hidden sm:inline">{full}</span>
                        {v.role ? <span className="ml-1 font-mono text-text">· {v.role}</span> : null}
                        {v.paused ? <span className="ml-1 font-mono text-warning">· paused</span> : null}
                      </span>
                    );
                  })}
                </p>
              </div>
              <span
                aria-hidden="true"
                className={`absolute left-0 top-[82px] block size-3 -translate-x-1/2 rounded-full ring-2 ring-surface ${traded ? "bg-primary" : "bg-[#8a8a92]"}`}
              />
              {/* leader from label to dot when the label sits on the upper row */}
              {/* starts under the label's last line (13px per extra venue) */}
              {r === 1 ? (
                <span
                  aria-hidden="true"
                  className="absolute left-0 w-px -translate-x-1/2 bg-border"
                  style={{ top: 34 + (g.members.length - 1) * 13, height: 46 - (g.members.length - 1) * 13 }}
                />
              ) : null}
            </div>
          );
        })}

        {ref !== null && market.oracle ? (
          <div className="absolute top-[78px] -translate-x-1/2 text-center" style={{ left: `${at(ref)}%` }}>
            <span aria-hidden="true" className="mx-auto block h-5 w-[2px] bg-text" />
            <p className="mt-1 whitespace-nowrap font-mono text-[11px] text-muted tabular">ref {priceE8(market.oracle.stockPriceE8)}</p>
          </div>
        ) : null}
      </div>
      <figcaption className="mt-1 font-mono text-xs text-muted">
        {buy && sell
          ? `Bought on ${chainName(buy.chainId)}, sold on ${chainName(sell.chainId)}; venue gap ${bps(market.gapBps)}. Prices in ${quoteSymbol}.`
          : `No trade proposed; venue gap ${bps(market.gapBps)}. Prices in ${quoteSymbol}.`}
      </figcaption>
    </figure>
  );
}
