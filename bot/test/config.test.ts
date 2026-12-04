import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assetsOf } from "../src/config/assets";
import { CHAIN_DEFS } from "../src/config/chains";
import { buildMarkets, type ChainConfig } from "../src/config";
import { loadDeployment, stockDeployment } from "../src/config/deployments";
import { parseEnv } from "../src/config/env";
import { policyFromEnv } from "../src/config/policy";

// Well-known Anvil test key #0. Public, never holds funds.
const TEST_KEY = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
/** Deployment files written by DeployEquityMesh.s.sol (dry run, simulated addresses). */
const DATA_DIR = fileURLToPath(new URL("./data/deployments", import.meta.url));

describe("env parsing", () => {
  it("applies BOT_SPEC defaults", () => {
    const env = parseEnv({ BOT_PRIVATE_KEY: TEST_KEY });
    expect(env.DRY_RUN).toBe(true);
    expect(env.CYCLE_INTERVAL_SEC).toBe(15);
    expect(env.REFERENCE_CHAIN_ID).toBe(84532);
    expect(env.MAX_SLIPPAGE_BPS).toBe(50);
    expect(env.PRICE_SOURCE).toBe("api");
    expect(env.PRICE_API_QUOTE).toBe("USD");
    expect(env.MARKET_HOURS).toBe("enforce");
    expect(env.STOCKS).toBeUndefined();
  });

  it("treats empty strings as unset (RPC falls back to default)", () => {
    const env = parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, BASE_SEPOLIA_RPC_URL: "", DRY_RUN: "  " });
    expect(env.BASE_SEPOLIA_RPC_URL).toBeUndefined();
    expect(env.DRY_RUN).toBe(true);
  });

  it("ignores keys it does not know (e.g. other wallets' private keys)", () => {
    const env = parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, DEPLOYER_PRIVATE_KEY: TEST_KEY }) as Record<string, unknown>;
    expect(env.DEPLOYER_PRIVATE_KEY).toBeUndefined();
  });

  it("rejects bad values with a readable message", () => {
    expect(() => parseEnv({})).toThrow(/BOT_PRIVATE_KEY/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: "0x1234" })).toThrow(/64 hex/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, DRY_RUN: "yes" })).toThrow(/DRY_RUN/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, MIN_NET_PROFIT: "-1" })).toThrow(/MIN_NET_PROFIT/);
  });

  it("rejects outdated keys instead of silently ignoring an override", () => {
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, MIN_NET_PROFIT_USD: "1.00" })).toThrow(/MIN_NET_PROFIT_USD: use MIN_NET_PROFIT/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, MIN_INVENTORY_USD: "5000" })).toThrow(/MIN_INVENTORY_QUOTE/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, MIN_INVENTORY_STOCK: "150000" })).toThrow(/MIN_INVENTORY_STOCK_VALUE/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, PRICE_API_URL: "https://x/MTLA" })).toThrow(/PRICE_API_BASE_URL/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, MARKET_SESSION: "OPEN" })).toThrow(/MARKET_HOURS/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, PRICE_SOURCE: "torontox" })).toThrow(/PRICE_SOURCE/);
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, MAX_NOTIONAL_USD: "" })).not.toThrow(); // empty = unset
  });
});

describe("chains", () => {
  it("has the three EVM venues plus optional Hedera; only the OP-stack L2s charge an L1 data fee", () => {
    expect(CHAIN_DEFS.map((d) => [d.chain.id, d.opStack, d.optional])).toEqual([
      [84532, true, false],
      [1301, true, false],
      [11155111, false, false],
      [296, false, true],
    ]);
  });

  it("assumes more gas per swap on Ethereum Sepolia (Amsterdam) than on the L2s", () => {
    expect(CHAIN_DEFS.map((d) => [d.chain.id, d.swapGas])).toEqual([
      [84532, 160_000n],
      [1301, 160_000n],
      [11155111, 300_000n],
      [296, 400_000n],
    ]);
  });

  it("reads SEPOLIA_RPC_URL", () => {
    expect(parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, SEPOLIA_RPC_URL: "https://rpc.example" }).SEPOLIA_RPC_URL).toBe("https://rpc.example");
  });
});

describe("policy", () => {
  it("converts whole USD amounts to raw token units (mUSDT has 6 decimals)", () => {
    const p = policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: TEST_KEY }));
    expect(p.minNetProfit).toBe(1_000_000n); // $1
    expect(p.maxNotional).toBe(20_000_000_000n); // $20k
    expect(p.maxRetryLoss).toBe(5_000_000n); // $5
    expect(p.maxDailyLoss).toBe(25_000_000n); // $25
    expect(p.minInventoryQuote).toBe(10_000_000_000n); // $10k
    expect(p.minInventoryStockValue).toBe(10_000_000_000n); // $10k per stock
    expect(p.maxOracleAgeSec).toBe(600); // API price (default)
  });

  it("keeps the notional cap below the hook's $25k per-swap limit", () => {
    const p = policyFromEnv(parseEnv({ BOT_PRIVATE_KEY: TEST_KEY }));
    expect(p.maxNotional < 25_000n * 10n ** 6n).toBe(true);
  });
});

describe("deployments (schema 3, several stocks per chain)", () => {
  const chains = (): ChainConfig[] =>
    [84532, 1301, 11155111].map((id) => ({
      chain: CHAIN_DEFS.find((d) => d.chain.id === id)!.chain,
      chainId: id,
      name: `chain ${id}`,
      rpcUrl: "http://fake",
      rpcIsPublicFallback: false,
      opStack: id !== 11155111,
      swapGas: 160_000n,
      deployment: loadDeployment(id, DATA_DIR),
    }));

  it("loads and validates every deployment file written by the deploy script", () => {
    for (const chainId of [84532, 1301, 11155111]) {
      const d = loadDeployment(chainId, DATA_DIR);
      expect(d.chainId).toBe(chainId);
      expect(d.quoteSymbol).toBe("mUSDT");
      expect(d.quoteDecimals).toBe(6);
      for (const t of d.tickers) {
        const s = stockDeployment(d, t)!;
        expect(s.ticker).toBe(t);
        expect(s.stockSymbol).toBe(`m${t}`);
        expect(s.stockIsCurrency0).toBe(s.currency0 === s.stockToken);
        if (s.venueType !== "uniswap-v4" || d.venueType !== "uniswap-v4") throw new Error("expected v4 deployments");
        expect(s.hook).toBe(d.hook); // one hook per chain, shared by every pool
      }
    }
    expect(stockDeployment(loadDeployment(11155111, DATA_DIR), "AAPL")).toBeNull();
  });

  it("builds one market per stock; a stock on one chain only is skipped with a warning", () => {
    const { markets, warnings } = buildMarkets(chains());
    expect(markets.map((m) => [m.ticker, m.venues.map((v) => v.chainId)])).toEqual([
      ["NVDA", [84532, 1301, 11155111]],
      ["AAPL", [84532, 1301]],
    ]);
    expect(warnings).toEqual([]);
    const aapl = markets[1]!.venues[0]!;
    expect(aapl.deployment.stockSymbol).toBe("mAAPL");
    if (aapl.venueType !== "uniswap-v4") throw new Error("expected a v4 venue");
    expect(aapl.poolKey.hooks).toBe(aapl.deployment.hook);

    const onlyBase = chains().map((c) =>
      c.chainId === 84532 ? c : ({ ...c, deployment: { ...c.deployment, tickers: ["NVDA"], stocks: { NVDA: c.deployment.stocks.NVDA! } } } as ChainConfig),
    );
    const r = buildMarkets(onlyBase);
    expect(r.markets.map((m) => m.ticker)).toEqual(["NVDA"]);
    expect(r.warnings[0]).toMatch(/AAPL is deployed on chain 84532 only/);
    expect(() => buildMarkets(onlyBase, ["AAPL"])).toThrow(/needs at least two chains/);
  });

  it("STOCKS selects and orders the traded stocks", () => {
    expect(buildMarkets(chains(), ["AAPL"]).markets.map((m) => m.ticker)).toEqual(["AAPL"]);
    expect(parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, STOCKS: "AAPL,NVDA" }).STOCKS).toBe("AAPL,NVDA");
    expect(() => parseEnv({ BOT_PRIVATE_KEY: TEST_KEY, STOCKS: "nvda" })).toThrow(/STOCKS/);
  });

  it("rejects an unknown chain", () => {
    expect(() => loadDeployment(1, DATA_DIR)).toThrow(/Cannot read deployment file/);
  });

  it("rejects an older single-stock deployment file with a clear message", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "deploy-"));
    const old = JSON.parse(readFileSync(path.join(DATA_DIR, "84532.json"), "utf8"));
    delete old.schemaVersion;
    writeFileSync(path.join(dir, "84532.json"), JSON.stringify(old));
    expect(() => loadDeployment(84532, dir)).toThrow(/older single-stock deployment/);
  });

  it("rejects a pool that is not stock / quote token", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "deploy-"));
    const bad = JSON.parse(readFileSync(path.join(DATA_DIR, "84532.json"), "utf8"));
    bad.stocks.AAPL.currency0 = bad.stocks.NVDA.stockToken;
    writeFileSync(path.join(dir, "84532.json"), JSON.stringify(bad));
    expect(() => loadDeployment(84532, dir)).toThrow(/AAPL/);
  });

  it("refuses tokens with other decimals or symbols that differ between venues", () => {
    const d = (over: object, stocks: Record<string, { stockSymbol: string; stockDecimals: number }> = { NVDA: { stockSymbol: "mNVDA", stockDecimals: 18 } }) => ({
      chainName: "X",
      quoteSymbol: "mUSDT",
      quoteDecimals: 6,
      stocks,
      ...over,
    });
    expect(() => assetsOf([d({ quoteDecimals: 2 })], ["NVDA"])).toThrow(/expects 6/);
    expect(() => assetsOf([d({}, { NVDA: { stockSymbol: "mNVDA", stockDecimals: 8 } })], ["NVDA"])).toThrow(/expects 18/);
    expect(() => assetsOf([d({}), d({}, { NVDA: { stockSymbol: "mOTHER", stockDecimals: 18 } })], ["NVDA"])).toThrow(/symbols differ/);
    expect(assetsOf([d({})], ["NVDA"])).toEqual({ quoteSymbol: "mUSDT", quoteDecimals: 6, stocks: [{ ticker: "NVDA", symbol: "mNVDA", decimals: 18 }] });
  });
});
