import type { InventorySnapshot, MarketLatest } from "@equitymesh/db";

/**
 * USD valuation of bot balances with integer math (no floats). Results are mUSDT raw units
 * (6 decimals) as strings, like every other amount in the API.
 *   stock (18 dec) x price (8 dec) / 1e20 -> 6 dec
 *   wei   (18 dec) x ETH/USD (8 dec) / 1e20 -> 6 dec
 */
const SCALE = 10n ** 20n;

export function valueInventory(inv: InventorySnapshot, markets: MarketLatest[]) {
  const prices = new Map<string, bigint>();
  let ethPriceE8: bigint | null = null;
  for (const m of markets) {
    if (m.view.reference) {
      prices.set(m.ticker, BigInt(m.view.reference.stockPriceE8));
      ethPriceE8 ??= BigInt(m.view.reference.ethPriceE8);
    }
  }

  let total = 0n;
  const chains = inv.chains.map((c) => {
    const stocks = Object.entries(c.stocks).map(([ticker, raw]) => {
      const p = prices.get(ticker);
      const value = p === undefined ? null : (BigInt(raw) * p) / SCALE;
      return { ticker, balance: raw, priceE8: p?.toString() ?? null, value: value?.toString() ?? null };
    });
    const ethValue = ethPriceE8 === null ? null : (BigInt(c.ethWei) * ethPriceE8) / SCALE;
    const chainTotal = BigInt(c.quote) + stocks.reduce((s, x) => s + BigInt(x.value ?? "0"), 0n) + (ethValue ?? 0n);
    total += chainTotal;
    return { chainId: c.chainId, quote: c.quote, ethWei: c.ethWei, ethValue: ethValue?.toString() ?? null, stocks, total: chainTotal.toString() };
  });
  return { cycleId: inv.cycleId, at: inv.at, phase: inv.phase, chains, total: total.toString() };
}
