import { describe, expect, it } from "vitest";
import { pickRoute } from "../src/monitor/monitor";

const v = (chainId: number, midPriceE8: bigint) => ({ chainId, midPriceE8 });

describe("pickRoute", () => {
  it("needs at least two active venues", () => {
    expect(pickRoute([])).toBeNull();
    expect(pickRoute([v(84532, 100n)])).toBeNull();
  });

  it("buys the cheapest and sells the richest", () => {
    const r = pickRoute([v(84532, 102n), v(1301, 98n)])!;
    expect(r.cheapest.chainId).toBe(1301);
    expect(r.richest.chainId).toBe(84532);
  });

  it("returns two different venues when prices are equal", () => {
    const r = pickRoute([v(84532, 100n), v(1301, 100n)])!;
    expect(r.cheapest.chainId).not.toBe(r.richest.chainId);
  });
});
