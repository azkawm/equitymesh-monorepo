import { describe, expect, it } from "vitest";
import { parseEnv } from "../src/config/env";
import { policyFromEnv } from "../src/config/policy";
import { withReferencePrice } from "../src/monitor/monitor";
import { apiPriceSource, decimalToE8, parsePriceResponse, priceUrl } from "../src/price/priceApi";
import { venue } from "./fixtures";

const TEST_KEY = "0x" + "11".repeat(32);
const NVDA_USD = { baseAsset: "NVDA", quoteAsset: "USD" };

/** Response in the API format (same shape as the TorontoX oracle API, docs/PRICE_API.md). */
const SAMPLE = {
  baseAsset: "NVDA",
  quoteAsset: "USD",
  spotPrice: "178.30",
  oraclePrice: "178.2000000000",
  oracleType: "SMA",
  oraclePeriod: "5m",
  oracleWindow: 200,
  oracleCalculationTime: 1796242800000,
  nextUpdate: 1796243086814,
  time: 1796243026814,
};

const fakeFetch = (status: number, body: unknown, json = true) =>
  (async () =>
    ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (!json) throw new SyntaxError("Unexpected token <");
        return body;
      },
    }) as Response) as typeof fetch;

describe("decimalToE8", () => {
  it("converts decimal strings exactly to 8 decimals", () => {
    expect(decimalToE8("696.4000000000")).toBe(69_640_000_000n);
    expect(decimalToE8("700")).toBe(70_000_000_000n);
    expect(decimalToE8("700.00")).toBe(70_000_000_000n);
    expect(decimalToE8("0.00000001")).toBe(1n);
  });

  it("rounds digits beyond 8 decimals half up", () => {
    expect(decimalToE8("1.123456784")).toBe(112_345_678n);
    expect(decimalToE8("1.123456785")).toBe(112_345_679n);
    expect(decimalToE8("1.999999999")).toBe(200_000_000n);
  });

  it("rejects anything that is not a plain decimal", () => {
    for (const bad of ["", "-1", "1e3", "7,00", " 700", "abc", "1."]) expect(() => decimalToE8(bad)).toThrow(/plain decimal/);
  });
});

describe("price API response", () => {
  it("uses the 5m SMA oraclePrice and the calculation time (seconds)", () => {
    const p = parsePriceResponse(SAMPLE, NVDA_USD);
    expect(p.priceE8).toBe(17_820_000_000n);
    expect(p.calculatedAt).toBe(1_796_242_800n);
    expect(p.raw).toBe("178.2000000000");
  });

  it("rejects another asset or currency", () => {
    expect(() => parsePriceResponse({ ...SAMPLE, baseAsset: "AAPL" }, NVDA_USD)).toThrow("price API returned AAPL/USD, expected NVDA/USD");
    expect(() => parsePriceResponse({ ...SAMPLE, quoteAsset: "IDR" }, NVDA_USD)).toThrow("expected NVDA/USD");
  });

  it("rejects malformed, missing or non-positive prices", () => {
    expect(() => parsePriceResponse({ ...SAMPLE, oraclePrice: 178.2 }, NVDA_USD)).toThrow(/oraclePrice/);
    expect(() => parsePriceResponse({ ...SAMPLE, oraclePrice: "-1" }, NVDA_USD)).toThrow(/oraclePrice/);
    expect(() => parsePriceResponse({ ...SAMPLE, oraclePrice: "0.000" }, NVDA_USD)).toThrow(/non-positive/);
    const { oracleCalculationTime: _, ...noTime } = SAMPLE;
    expect(() => parsePriceResponse(noTime, NVDA_USD)).toThrow(/oracleCalculationTime/);
    expect(() => parsePriceResponse(null, NVDA_USD)).toThrow(/unexpected price API response/);
  });

  it("price source: HTTP and JSON errors are reported, never turned into a price", async () => {
    const src = (f: typeof fetch) => apiPriceSource({ baseUrl: "https://example.invalid/api/v1/oracle", ticker: "NVDA", quoteAsset: "USD", fetchFn: f });
    expect((await src(fakeFetch(200, SAMPLE))()).priceE8).toBe(17_820_000_000n);
    await expect(src(fakeFetch(502, {}))()).rejects.toThrow(/HTTP 502 for NVDA/);
    await expect(src(fakeFetch(404, { error: "unknown_asset" }))()).rejects.toThrow(/HTTP 404/);
    await expect(src(fakeFetch(200, null, false))()).rejects.toThrow(/non-JSON/);
  });

  it("requests <base>/<TICKER>, tolerating a trailing slash", async () => {
    expect(priceUrl("https://x.example/api/v1/oracle/", "ZM")).toBe("https://x.example/api/v1/oracle/ZM");
    let seen = "";
    const spy = (async (url: string) => ((seen = url), { ok: true, status: 200, json: async () => ({ ...SAMPLE, baseAsset: "MSFT" }) })) as unknown as typeof fetch;
    await apiPriceSource({ baseUrl: "https://x.example/api/v1/oracle", ticker: "MSFT", quoteAsset: "USD", fetchFn: spy })();
    expect(seen).toBe("https://x.example/api/v1/oracle/MSFT");
  });
});

describe("API price as the risk engine's reference", () => {
  it("replaces the stock reference, keeps the chain's ETH price, recomputes deviation and age", () => {
    const v = venue(84532, 180_00000000n); // pool at 180, on-chain oracle 180
    const ref = parsePriceResponse(SAMPLE, NVDA_USD); // 178.20
    const out = withReferencePrice(v, ref, 1_796_242_830n); // 30 s after the API computed it
    expect(out.oracle.source).toBe("api");
    expect(out.oracle.stockPriceE8).toBe(17_820_000_000n);
    expect(out.oracle.ethPriceE8).toBe(v.oracle.ethPriceE8);
    expect(out.oracle.ageSec).toBe(30);
    expect(out.deviationBps).toBe(101); // pool 180 is +1.01% above 178.20
    expect(withReferencePrice(v, ref, 1_796_242_000n).oracle.ageSec).toBe(0); // clock behind the API: not negative
  });

  it("freshness limit: 10 min for the API, 1 h for the on-chain oracle", () => {
    expect(policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: TEST_KEY })).maxOracleAgeSec).toBe(600);
    expect(policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, PRICE_SOURCE: "onchain" })).maxOracleAgeSec).toBe(3600);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, PRICE_SOURCE: "chainlink" })).toThrow(/PRICE_SOURCE/);
  });
});
