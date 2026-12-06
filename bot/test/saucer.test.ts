import { describe, expect, it } from "vitest";
import { encodeAbiParameters, encodeEventTopics, type Address, type TransactionReceipt } from "viem";
import { v3PoolAbi } from "../src/chain/abis";
import {
  canonicalPoolState,
  quoteSaucer,
  saucerAmountOut,
  saucerLimits,
  saucerPath,
  simulateSaucerSwap,
  sqrtUnitFactor,
} from "../src/chain/saucer";
import type { VenuePublicClient } from "../src/chain/clients";
import type { SaucerVenueConfig } from "../src/config";
import { mulDiv, priceE8FromSqrtPriceX96, scaleFor, sqrt, sqrtPriceX96FromPriceE8, toCanonicalStock } from "@equitymesh/core/price";
import { quoteExactInputLocal, zeroForOneFor } from "../src/math/swap";

const MUSDT = "0x0000000000000000000000000000000000501a01" as Address; // HTS ids: created first -> lower address
const MNVDA = "0x0000000000000000000000000000000000501a02" as Address;
const POOL = "0x00000000000000000000000000000000005c0001" as Address;
const BOT = "0x00000000000000000000000000000000000b0b01" as Address;
const QUOTER = "0x00000000000000000000000000000000001535b2" as Address;
const ROUTER = "0x0000000000000000000000000000000000159398" as Address;

function saucerVenue(stockIsCurrency0 = false): SaucerVenueConfig {
  return {
    venueType: "saucerswap-v2",
    chainId: 296,
    name: "Hedera Testnet",
    swapGas: 400_000n,
    opStack: false,
    deployment: {
      venueType: "saucerswap-v2",
      ticker: "NVDA",
      stockToken: MNVDA,
      stockDecimals: 8,
      quoteToken: MUSDT,
      pool: POOL,
      stockIsCurrency0,
      lpFee: 3000,
      saucerswap: { quoterV2: QUOTER, swapRouter: ROUTER },
      venueLimits: { paused: false, maxQuotePerSwap: "25000000000", maxStockPerSwap: "15300000000" },
    },
  } as unknown as SaucerVenueConfig;
}

describe("SaucerSwap venue: units", () => {
  it("encodes a single-hop path as tokenIn | fee (3 bytes) | tokenOut", () => {
    const p = saucerPath(MUSDT, 3000, MNVDA);
    expect(p).toBe(`${MUSDT}000bb8${MNVDA.slice(2)}`);
    expect((p.length - 2) / 2).toBe(43);
  });

  it("converts the deployment's native limits to the bot's 18-decimal stock units", () => {
    expect(saucerLimits(saucerVenue())).toEqual({ paused: false, maxQuotePerSwap: 25_000_000_000n, maxStockPerSwap: 153n * 10n ** 18n });
  });

  it("needs an even decimals difference so sqrtPrice and liquidity scale exactly", () => {
    expect(sqrtUnitFactor(8)).toBe(10n ** 5n);
    expect(sqrtUnitFactor(18)).toBe(1n);
    expect(() => sqrtUnitFactor(7)).toThrow(/even difference/);
  });

  for (const stockIsCurrency0 of [true, false]) {
    it(`canonical pool state keeps the price and trade sizes (stock is currency${stockIsCurrency0 ? 0 : 1})`, () => {
      // $500k mUSDT full-range pool at 180 USD, stock with 8 decimals
      const priceE8 = 180_00000000n;
      const quoteRaw = 500_000n * 10n ** 6n;
      const stockRaw = mulDiv(quoteRaw, scaleFor(8), priceE8);
      const native = { sqrtPriceX96: sqrtPriceX96FromPriceE8(priceE8, stockIsCurrency0, 8), liquidity: sqrt(quoteRaw * stockRaw) };
      const canon = canonicalPoolState(native.sqrtPriceX96, native.liquidity, 8, stockIsCurrency0);

      const nativePrice = priceE8FromSqrtPriceX96(native.sqrtPriceX96, stockIsCurrency0, 8);
      const canonPrice = priceE8FromSqrtPriceX96(canon.sqrtPriceX96, stockIsCurrency0);
      expect(Number(canonPrice - priceE8)).toBeGreaterThanOrEqual(-2);
      expect(Number(canonPrice - nativePrice)).toBeLessThanOrEqual(2);
      expect(Number(canonPrice - nativePrice)).toBeGreaterThanOrEqual(-2);

      // buy $1,000 of stock: canonical model output = native output scaled up (within one native unit)
      const buyIn = 1_000n * 10n ** 6n;
      const nativeBuy = quoteExactInputLocal({ ...native, lpFee: 3000 }, zeroForOneFor(stockIsCurrency0, true), buyIn).amountOut;
      const canonBuy = quoteExactInputLocal({ ...canon, lpFee: 3000 }, zeroForOneFor(stockIsCurrency0, true), buyIn).amountOut;
      const diffBuy = canonBuy - toCanonicalStock(nativeBuy, 8);
      expect(diffBuy >= -(10n ** 10n) && diffBuy <= 10n ** 10n).toBe(true);

      // sell 1 stock: same quote out (within a couple of raw units)
      const nativeSell = quoteExactInputLocal({ ...native, lpFee: 3000 }, zeroForOneFor(stockIsCurrency0, false), 10n ** 8n).amountOut;
      const canonSell = quoteExactInputLocal({ ...canon, lpFee: 3000 }, zeroForOneFor(stockIsCurrency0, false), 10n ** 18n).amountOut;
      expect(Number(canonSell - nativeSell)).toBeLessThanOrEqual(2);
      expect(Number(canonSell - nativeSell)).toBeGreaterThanOrEqual(-2);
    });
  }
});

describe("SaucerSwap venue: quoter / router / receipt", () => {
  it("quotes by simulating the router swap from the trader (the quoter is not associated with our tokens)", async () => {
    const TRADER = "0x00000000000000000000000000000000000000b0" as Address;
    type Call = { account: Address; address: Address; functionName: string; args: readonly [{ path: string; recipient: Address; amountIn: bigint; amountOutMinimum: bigint; deadline: bigint }] };
    const calls: Call[] = [];
    const publicClient = {
      simulateContract: async (req: Call) => {
        calls.push(req);
        return { result: 123_45678901n };
      },
    } as unknown as VenuePublicClient;
    const venue = saucerVenue();
    // buy: quote in (unchanged), stock out (8 -> 18 decimals)
    expect(await quoteSaucer({ venue, publicClient }, TRADER, true, 1_000_000n)).toBe(123_45678901n * 10n ** 10n);
    expect(calls[0]).toMatchObject({ account: TRADER, address: ROUTER, functionName: "exactInput" });
    expect(calls[0]!.args[0]).toMatchObject({ path: saucerPath(MUSDT, 3000, MNVDA), recipient: TRADER, amountIn: 1_000_000n, amountOutMinimum: 0n });
    expect(calls[0]!.args[0].deadline > BigInt(Math.floor(Date.now() / 1000))).toBe(true);
    // sell: stock in (18 -> 8 decimals, truncated), quote out unchanged
    expect(await quoteSaucer({ venue, publicClient }, TRADER, false, 2n * 10n ** 18n + 5n)).toBe(123_45678901n);
    expect(calls[1]!.args[0]).toMatchObject({ path: saucerPath(MNVDA, 3000, MUSDT), amountIn: 2n * 10n ** 8n });
  });

  it("simulates exactInput with native amounts and the bot as recipient", async () => {
    let seen: { address: Address; functionName: string; args: readonly [Record<string, unknown>] } | undefined;
    const publicClient = {
      simulateContract: async (req: typeof seen) => {
        seen = req;
        return { request: { fake: true }, result: 5_00000000n };
      },
    } as unknown as VenuePublicClient;
    const account = { address: BOT } as Parameters<typeof simulateSaucerSwap>[1];
    const r = await simulateSaucerSwap({ venue: saucerVenue(), publicClient }, account, {
      quoteToStock: true,
      amountIn: 900_000_000n,
      minOut: 4_99n * 10n ** 16n + 123n,
      deadline: 99n,
    });
    expect(r.result).toBe(5n * 10n ** 18n);
    expect(seen!.address).toBe(ROUTER);
    expect(seen!.functionName).toBe("exactInput");
    expect(seen!.args[0]).toEqual({
      path: saucerPath(MUSDT, 3000, MNVDA),
      recipient: BOT,
      deadline: 99n,
      amountIn: 900_000_000n,
      amountOutMinimum: 4_99000000n,
    });
  });

  function receiptWithSwap(amount0: bigint, amount1: bigint, recipient: Address = BOT, address: Address = POOL): TransactionReceipt {
    const topics = encodeEventTopics({ abi: v3PoolAbi, eventName: "Swap", args: { sender: ROUTER, recipient } });
    const data = encodeAbiParameters(
      [{ type: "int256" }, { type: "int256" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }],
      [amount0, amount1, 2n ** 96n, 10n ** 12n, 0],
    );
    return { logs: [{ address, topics, data, blockNumber: 1n, logIndex: 0, transactionHash: "0x01", transactionIndex: 0, blockHash: "0x02", removed: false }] } as unknown as TransactionReceipt;
  }

  it("reads the bot's amount out from the pool Swap event (pool deltas: negative = paid out)", () => {
    const venue = saucerVenue(false); // stock = currency1
    // buy: bot pays 1000 mUSDT (token0 +), receives 5.5 mNVDA (token1 -)
    expect(saucerAmountOut(venue, receiptWithSwap(1_000_000_000n, -5_50000000n), BOT, true)).toBe(55n * 10n ** 17n);
    // sell: bot pays stock (token1 +), receives 990 mUSDT (token0 -)
    expect(saucerAmountOut(venue, receiptWithSwap(-990_000_000n, 5_50000000n), BOT, false)).toBe(990_000_000n);
    // someone else's swap or another pool: not counted
    expect(saucerAmountOut(venue, receiptWithSwap(1n, -1n, ROUTER), BOT, true)).toBeNull();
    expect(saucerAmountOut(venue, receiptWithSwap(1n, -1n, BOT, MUSDT), BOT, true)).toBeNull();
  });
});

describe("SaucerSwap venue: markets", () => {
  it("adds Hedera to the NVDA market when its deployment exists (other stocks stay EVM-only)", async () => {
    const { buildMarkets } = await import("../src/config");
    const { CHAIN_DEFS } = await import("../src/config/chains");
    const { loadDeployment, saucerChainDeploymentSchema } = await import("../src/config/deployments");
    const path = await import("node:path");
    const DATA_DIR = path.join(import.meta.dirname, "data", "deployments");
    const hedera = saucerChainDeploymentSchema.parse({
      schemaVersion: 3,
      venueType: "saucerswap-v2",
      chainId: 296,
      chainName: "Hedera Testnet",
      rpcAlias: "hedera_testnet",
      deployedAtBlock: 1,
      deployer: BOT,
      deployerAccountId: "0.0.7001",
      bot: BOT,
      noiseTrader: BOT,
      quoteToken: MUSDT,
      quoteTokenId: "0.0.5249537",
      quoteSymbol: "mUSDT",
      quoteDecimals: 6,
      ethOracle: POOL,
      nativeSymbol: "HBAR",
      saucerswap: { factory: ROUTER, swapRouter: ROUTER, quoterV2: QUOTER, positionManager: ROUTER },
      lpFee: 3000,
      tickSpacing: 60,
      venueLimits: { paused: false, maxQuotePerSwap: "0", maxStockPerSwap: "0" },
      tickers: ["NVDA"],
      stocks: {
        NVDA: {
          ticker: "NVDA",
          stockToken: MNVDA,
          stockTokenId: "0.0.5249538",
          stockSymbol: "mNVDA",
          stockDecimals: 8,
          stockOracle: POOL,
          uiCompanion: POOL,
          pool: POOL,
          currency0: MUSDT,
          currency1: MNVDA,
          stockIsCurrency0: false,
          addedAtBlock: 1,
        },
      },
    });
    const chains = [84532, 1301, 11155111, 296].map((id) => ({
      chain: CHAIN_DEFS.find((d) => d.chain.id === id)!.chain,
      chainId: id,
      name: `chain ${id}`,
      rpcUrl: "http://fake",
      rpcIsPublicFallback: false,
      opStack: false,
      swapGas: 160_000n,
      deployment: id === 296 ? hedera : loadDeployment(id, DATA_DIR),
    }));
    const { markets } = buildMarkets(chains);
    const nvda = markets.find((m) => m.ticker === "NVDA")!;
    expect(nvda.venues.map((v) => [v.chainId, v.venueType])).toEqual([
      [84532, "uniswap-v4"],
      [1301, "uniswap-v4"],
      [11155111, "uniswap-v4"],
      [296, "saucerswap-v2"],
    ]);
    expect(markets.find((m) => m.ticker === "AAPL")!.venues.map((v) => v.chainId)).toEqual([84532, 1301]);
  });
});
