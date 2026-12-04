import { loadDeployment, saucerChainDeploymentSchema, type V4ChainDeployment } from "@equitymesh/core/deployments";
import { sqrtPriceX96FromPriceE8 } from "@equitymesh/core/price";
import { listSwaps, openDb, oraclePriceHistory, poolPricePoints, indexerStatus, type Db } from "@equitymesh/db";
import { encodeAbiParameters, encodeEventTopics, getAddress, type Address, type Hex } from "viem";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FEED_ORACLE_EVENTS, HOOK_EVENTS, MOCK_ORACLE_EVENTS, POOL_MANAGER_EVENTS, ROUTER_EVENTS, V3_POOL_EVENTS } from "../src/abi";
import { CHAINS, feedAssetId, loadIndexerEnv, parseFeedOracles, planChain, type ChainPlan } from "../src/config";
import { decodeChunk, type RawLog } from "../src/decode";
import { getLogsAdaptive, isHistoryError, isRangeError, RangeSizer, withHistoryFallback, type LogClient } from "../src/fetch";
import { ChainIndexer } from "../src/indexer";

const base = CHAINS[0];
const loaded = loadDeployment(84532);
if (loaded.venueType !== "uniswap-v4") throw new Error("expected a Uniswap v4 deployment for Base Sepolia");
const deployment: V4ChainDeployment = loaded;
const env = loadIndexerEnv({}).env;
const FEED: Address = "0x00000000000000000000000000000000000Fee0d";
const plan: ChainPlan = planChain(base, deployment, { ...env, PRICE_API_EXCHANGE: "NASDAQ", INDEXER_CONFIRMATIONS: undefined }, { address: FEED });
const NVDA = deployment.stocks.NVDA!;
const START = deployment.deployedAtBlock;
const T = 1_796_330_000; // unix seconds

let logIndex = 0;
function log(address: Address, topics: Hex[], data: Hex, block: number, tx: Hex): RawLog {
  return { address, topics: topics as [Hex, ...Hex[]], data, blockNumber: BigInt(block), logIndex: logIndex++, transactionHash: tx };
}
const tx = (n: number) => `0x${n.toString(16).padStart(64, "0")}` as Hex;

/** a router swap: hook EquityMeshSwap then router SwapExecuted, as the contracts emit them */
function routerSwap(o: { block: number; tx: Hex; trader: Address; buy: boolean; quote: bigint; stock: bigint; priceE8: bigint }): RawLog[] {
  // stock is currency0 on Base Sepolia. Swapper's deltas: BUY = pay quote (1), receive stock (0)
  const amount0 = o.buy ? o.stock : -o.stock;
  const amount1 = o.buy ? -o.quote : o.quote;
  const sqrt = sqrtPriceX96FromPriceE8(o.priceE8, true);
  return [
    log(
      deployment.hook,
      encodeEventTopics({ abi: HOOK_EVENTS, eventName: "EquityMeshSwap", args: { poolId: NVDA.poolId, sender: deployment.router, executorTag: tx(0) } }) as Hex[],
      encodeAbiParameters([{ type: "int128" }, { type: "int128" }, { type: "uint160" }, { type: "int24" }], [amount0, amount1, sqrt, -10]),
      o.block,
      o.tx,
    ),
    log(
      deployment.router,
      encodeEventTopics({ abi: ROUTER_EVENTS, eventName: "SwapExecuted", args: { poolId: NVDA.poolId, trader: o.trader } }) as Hex[],
      encodeAbiParameters([{ type: "bool" }, { type: "uint256" }, { type: "uint256" }], [!o.buy, o.buy ? o.quote : o.stock, o.buy ? o.stock : o.quote]),
      o.block,
      o.tx,
    ),
  ];
}

function initLog(block: number, priceE8: bigint): RawLog {
  return log(
    deployment.poolManager,
    encodeEventTopics({ abi: POOL_MANAGER_EVENTS, eventName: "Initialize", args: { id: NVDA.poolId, currency0: NVDA.currency0, currency1: NVDA.currency1 } }) as Hex[],
    encodeAbiParameters(
      [{ type: "uint24" }, { type: "int24" }, { type: "address" }, { type: "uint160" }, { type: "int24" }],
      [deployment.lpFee, deployment.tickSpacing, deployment.hook, sqrtPriceX96FromPriceE8(priceE8, true), 0],
    ),
    block,
    tx(9000),
  );
}

function mockOracleLog(oracle: Address, block: number, answer: bigint): RawLog {
  return log(
    oracle,
    encodeEventTopics({ abi: MOCK_ORACLE_EVENTS, eventName: "PriceUpdated", args: { roundId: 1n } }) as Hex[],
    encodeAbiParameters([{ type: "int256" }, { type: "uint256" }], [answer, BigInt(T)]),
    block,
    tx(9001),
  );
}

function feedLog(ticker: string, block: number, price: bigint): RawLog {
  return log(
    FEED,
    encodeEventTopics({ abi: FEED_ORACLE_EVENTS, eventName: "PriceUpdated", args: { assetId: feedAssetId(ticker, "NASDAQ") } }) as Hex[],
    encodeAbiParameters([{ type: "uint256" }, { type: "uint64" }, { type: "uint64" }, { type: "bool" }], [price, BigInt(T - 5), BigInt(T), true]),
    block,
    tx(9002),
  );
}

const ctx = {
  chainId: plan.chainId,
  roles: plan.roles,
  pools: plan.pools,
  feedAssets: plan.feedAssets,
  bot: plan.bot,
  noiseTrader: plan.noiseTrader,
  poolManager: deployment.poolManager,
};
const timesFor = (logs: RawLog[]) => new Map(logs.map((l) => [Number(l.blockNumber), T * 1000 + Number(l.blockNumber) - START]));

describe("config", () => {
  it("never loads keys other than RPC / database / indexer settings", () => {
    const { env: e } = loadIndexerEnv({ BOT_PRIVATE_KEY: "0x" + "11".repeat(32), INDEXER_POLL_SEC: "3" } as Record<string, string>);
    expect(e.INDEXER_POLL_SEC).toBe(3);
    expect(Object.keys(e).some((k) => /KEY/i.test(k) && k !== "DATABASE_AUTH_TOKEN")).toBe(false);
  });

  it("plans one log stream from the deploy block plus the pool-init stream", () => {
    expect(plan.streams.map((s) => s.key)).toEqual([`logs@${START}`, `init@${START}`]);
    expect(plan.streams[0]!.addresses).toEqual(
      expect.arrayContaining([deployment.hook, deployment.router, deployment.ethOracle, NVDA.stockOracle, FEED]),
    );
    expect(plan.streams[1]!.poolIds).toHaveLength(4);
    expect(plan.pools.size).toBe(4);
  });

  it("reads PRICE_FEED_ORACLES", () => {
    const m = parseFeedOracles("84532=0x00000000000000000000000000000000000fee0d@123, 1301=0x00000000000000000000000000000000000fee0e");
    expect(m.get(84532)?.address.toLowerCase()).toBe("0x00000000000000000000000000000000000fee0d");
    expect(m.get(84532)?.fromBlock).toBe(123);
    expect(m.get(1301)?.fromBlock).toBeUndefined();
    expect(() => parseFeedOracles("base=0x1")).toThrow("PRICE_FEED_ORACLES");
  });

  it("uses the same asset id as the price feed", () => {
    expect(feedAssetId("NVDA", "NASDAQ")).toBe("0x8568d4c8c402d2119accf27b4930ea531a4b4ab9675ace838d8c3243f38b0eb1");
  });
});

describe("decodeChunk", () => {
  it("decodes a bot buy and a noise sell with trader, side, amounts and pool price", () => {
    const logs = [
      ...routerSwap({ block: START + 10, tx: tx(1), trader: deployment.bot, buy: true, quote: 4_219_030_000n, stock: 23_646_700_000_000_000_000n, priceE8: 181_00000000n }),
      ...routerSwap({ block: START + 11, tx: tx(2), trader: deployment.noiseTrader, buy: false, quote: 500_000_000n, stock: 2_770_000_000_000_000_000n, priceE8: 180_50000000n }),
    ];
    const rows = decodeChunk(ctx, logs, timesFor(logs));
    expect(rows.swaps).toHaveLength(2);
    const [buy, sell] = rows.swaps!;
    expect(buy).toMatchObject({ ticker: "NVDA", side: "BUY", traderLabel: "bot", quoteAmount: "4219030000", stockAmount: "23646700000000000000" });
    expect(Number(buy!.priceE8)).toBeCloseTo(181_00000000, -1);
    expect(sell).toMatchObject({ side: "SELL", traderLabel: "noise", trader: deployment.noiseTrader, quoteAmount: "500000000" });
  });

  it("labels a swap without our router as 'other' and still records its price", () => {
    const [hookLog] = routerSwap({ block: START + 12, tx: tx(3), trader: deployment.bot, buy: true, quote: 1_000_000n, stock: 5_000_000_000_000_000n, priceE8: 182_00000000n });
    const rows = decodeChunk(ctx, [hookLog!], timesFor([hookLog!]));
    expect(rows.swaps![0]).toMatchObject({ trader: null, traderLabel: "other" });
  });

  it("decodes pool inits, mock oracle and feed oracle updates; ignores unknown assets", () => {
    const logs = [
      initLog(START, 180_00000000n),
      mockOracleLog(NVDA.stockOracle, START + 1, 180_00000000n),
      mockOracleLog(deployment.ethOracle, START + 1, 3_000_00000000n),
      feedLog("NVDA", START + 2, 180_12500000n),
      feedLog("TSLA", START + 2, 400_00000000n),
    ];
    const rows = decodeChunk(ctx, logs, timesFor(logs));
    // sqrt price rounds up, the read-back truncates: 1e-8 under, same as the contracts' PriceMath
    expect(rows.inits![0]).toMatchObject({ ticker: "NVDA", priceE8: "17999999999" });
    expect(rows.oracle!.map((o) => [o.kind, o.ticker, o.priceE8])).toEqual([
      ["mock-stock", "NVDA", "18000000000"],
      ["mock-eth", "ETH", "300000000000"],
      ["feed", "NVDA", "18012500000"],
    ]);
    expect(rows.oracle![2]).toMatchObject({ observedAtSec: T - 5, marketOpen: true });
  });

  it("handles pools where the stock is currency1", () => {
    const pools = new Map([[NVDA.poolId.toLowerCase(), { ticker: "NVDA", stockIsCurrency0: false, stockDecimals: 18 }]]);
    const sqrt = sqrtPriceX96FromPriceE8(180_00000000n, false);
    // stock is currency1: BUY = receive stock (1), pay quote (0)
    const l = log(
      deployment.hook,
      encodeEventTopics({ abi: HOOK_EVENTS, eventName: "EquityMeshSwap", args: { poolId: NVDA.poolId, sender: deployment.router, executorTag: tx(0) } }) as Hex[],
      encodeAbiParameters([{ type: "int128" }, { type: "int128" }, { type: "uint160" }, { type: "int24" }], [-180_000_000n, 10n ** 18n, sqrt, 0]),
      START,
      tx(4),
    );
    const [s] = decodeChunk({ ...ctx, pools }, [l], timesFor([l])).swaps!;
    expect(s).toMatchObject({ side: "BUY", quoteAmount: "180000000", stockAmount: "1000000000000000000" });
    expect(Number(s!.priceE8)).toBeCloseTo(180_00000000, -1);
  });
});

describe("getLogs ranges", () => {
  it("tells range errors from rate limits", () => {
    expect(isRangeError(new Error("query returned more than 10000 results"))).toBe(true);
    expect(isRangeError({ details: "exceed maximum block range: 1000" })).toBe(true);
    expect(isRangeError(new Error("eth_getLogs is limited to a 1000 range"))).toBe(true);
    expect(isRangeError(new Error("429 Too Many Requests"))).toBe(false);
    expect(isRangeError(new Error("fetch failed"))).toBe(false);
  });

  it("switches to the fallback RPC for good when the configured one refuses old blocks", async () => {
    const refusing = { getLogs: async () => { throw Object.assign(new Error("Requested resource not found."), { details: "Historical queries outside the latest 128 blocks require an API key" }); } } as unknown as LogClient;
    let fallbackCalls = 0;
    const fallback = { getLogs: async () => (fallbackCalls++, []) } as unknown as LogClient;
    const switched: unknown[] = [];
    const c = withHistoryFallback(refusing, fallback, (e) => switched.push(e));
    await c.getLogs({ address: [], fromBlock: 1n, toBlock: 2n });
    await c.getLogs({ address: [], fromBlock: 3n, toBlock: 4n });
    expect([switched.length, fallbackCalls]).toEqual([1, 2]);
    expect(isHistoryError(new Error("pruned history unavailable"))).toBe(true);
    expect(isHistoryError(new Error("fetch failed"))).toBe(false);
    await expect(withHistoryFallback(refusing, undefined, () => {}).getLogs({ address: [], fromBlock: 1n, toBlock: 1n })).rejects.toThrow("not found");
  });

  it("halves the range until the RPC accepts it, then grows back", async () => {
    const calls: [bigint, bigint][] = [];
    const client = {
      getLogs: async ({ fromBlock, toBlock }: { fromBlock: bigint; toBlock: bigint }) => {
        calls.push([fromBlock, toBlock]);
        if (toBlock - fromBlock + 1n > 500n) throw new Error("block range is too large");
        return [];
      },
    } as unknown as LogClient;
    const sizer = new RangeSizer(2000);
    const r = await getLogsAdaptive(client, sizer, { addresses: [] }, 100, 10_000);
    expect(r.toBlock).toBe(599);
    expect(calls.map(([a, b]) => Number(b - a + 1n))).toEqual([2000, 1000, 500]);
    for (let i = 0; i < 5; i++) sizer.success();
    expect(sizer.size).toBe(1000);
  });
});

describe("ChainIndexer", () => {
  let db: Db;
  beforeEach(async () => {
    db = await openDb({ url: ":memory:" });
  });
  afterEach(() => db.close());

  /** a fake chain: logs at given blocks, filtered like eth_getLogs */
  function fakeChain(head: number, logs: RawLog[], maxRange = 1_000_000) {
    let calls = 0;
    const client: LogClient = {
      getBlockNumber: async () => BigInt(head),
      getBlock: async ({ blockNumber }) => ({ timestamp: BigInt(T) + blockNumber - BigInt(START) }),
      getLogs: async ({ address, fromBlock, toBlock, topics }) => {
        calls++;
        if (toBlock - fromBlock + 1n > BigInt(maxRange)) throw new Error("block range is too large");
        const addrs = address.map((a) => a.toLowerCase());
        return logs.filter((l) => {
          if (l.blockNumber! < fromBlock || l.blockNumber! > toBlock || !addrs.includes(l.address.toLowerCase())) return false;
          if (!topics) return true;
          return topics.every((t, i) => t === null || (Array.isArray(t) ? t.map((x) => x.toLowerCase()) : [t.toLowerCase()]).includes(l.topics[i]!.toLowerCase()));
        }) as never;
      },
    };
    return { client, calls: () => calls };
  }

  it("backfills from the deploy block, stays `confirmations` behind, and resumes from its cursor", async () => {
    const logs = [
      initLog(START + 3, 180_00000000n), // lands a few blocks after the recorded block (forge --slow)
      ...routerSwap({ block: START + 50, tx: tx(1), trader: deployment.bot, buy: true, quote: 1_000_000_000n, stock: 5_500_000_000_000_000_000n, priceE8: 181_00000000n }),
      ...routerSwap({ block: START + 95, tx: tx(2), trader: deployment.noiseTrader, buy: false, quote: 100_000_000n, stock: 550_000_000_000_000_000n, priceE8: 180_90000000n }),
    ];
    const chain = fakeChain(START + 100, logs, 40);
    const idx = new ChainIndexer(plan, chain.client, db, { maxRange: 40 });
    const first = await idx.pass();
    expect(first).toEqual({ caughtUp: true, safeHead: START + 90 }); // 10 confirmations on Base
    expect((await listSwaps(db)).items.map((s) => s.traderLabel)).toEqual(["bot"]);

    const later = new ChainIndexer(plan, fakeChain(START + 120, logs).client, db, { maxRange: 1000 });
    await later.pass();
    expect((await listSwaps(db)).items.map((s) => s.traderLabel)).toEqual(["noise", "bot"]);

    const prices = await poolPricePoints(db, { ticker: "NVDA" });
    expect(prices.points.map((p) => p.kind)).toEqual(["init", "swap", "swap"]);
    const status = await indexerStatus(db);
    expect(status.find((c) => c.stream.startsWith("logs@"))).toMatchObject({ nextBlock: START + 111, headBlock: START + 110, lagBlocks: 0 });
  });

  it("stops reading the pool-init stream once every pool is found", async () => {
    const otherInits = ["AAPL", "ZM", "MSFT"].map((t) => {
      const s = deployment.stocks[t]!;
      return log(
        deployment.poolManager,
        encodeEventTopics({ abi: POOL_MANAGER_EVENTS, eventName: "Initialize", args: { id: s.poolId, currency0: s.currency0, currency1: s.currency1 } }) as Hex[],
        encodeAbiParameters(
          [{ type: "uint24" }, { type: "int24" }, { type: "address" }, { type: "uint160" }, { type: "int24" }],
          [deployment.lpFee, deployment.tickSpacing, deployment.hook, sqrtPriceX96FromPriceE8(100_00000000n, true), 0],
        ),
        START + 1,
        tx(7000),
      );
    });
    const chain = fakeChain(START + 100, [initLog(START + 1, 180_00000000n), ...otherInits]);
    await new ChainIndexer(plan, chain.client, db, { maxRange: 1000 }).pass();
    // 50 new blocks, fresh process: only the logs stream reads them; the init stream is finished
    const next = fakeChain(START + 150, []);
    await new ChainIndexer(plan, next.client, db, { maxRange: 1000 }).pass();
    expect(next.calls()).toBe(1);
  });

  it("indexes feed oracle prices for traded tickers", async () => {
    const chain = fakeChain(START + 100, [feedLog("NVDA", START + 5, 180_12500000n)]);
    await new ChainIndexer(plan, chain.client, db, { maxRange: 1000 }).pass();
    expect((await oraclePriceHistory(db, { ticker: "NVDA", kind: "feed" })).map((o) => o.priceE8)).toEqual(["18012500000"]);
  });
});

describe("Hedera (SaucerSwap V2 pools)", () => {
  const hedera = CHAINS.find((c) => c.chain.id === 296)!;
  const H = (n: number): Address => getAddress(`0x${n.toString(16).padStart(40, "0")}`);
  const [MUSDT, MNVDA, POOL, ORACLE, HBAR_ORACLE, BOT, NOISE] = [0x501a01, 0x501a02, 0x5c0001, 0x0c0001, 0x0c0002, 0xb0b001, 0xb0b002].map(H) as [
    Address, Address, Address, Address, Address, Address, Address,
  ];
  const D_START = 25_000_000;
  const hd = saucerChainDeploymentSchema.parse({
    schemaVersion: 3,
    venueType: "saucerswap-v2",
    chainId: 296,
    chainName: "hedera-testnet",
    rpcAlias: "hedera_testnet",
    deployedAtBlock: D_START,
    deployer: H(0xd0d0),
    deployerAccountId: "0.0.53456",
    bot: BOT,
    noiseTrader: NOISE,
    quoteToken: MUSDT,
    quoteTokenId: "0.0.5249537",
    quoteSymbol: "mUSDT",
    quoteDecimals: 6,
    ethOracle: HBAR_ORACLE,
    nativeSymbol: "HBAR",
    saucerswap: { factory: H(0x1243ee), swapRouter: H(0x159398), quoterV2: H(0x1535b2), positionManager: H(0x13f618) },
    lpFee: 3000,
    tickSpacing: 60,
    venueLimits: { paused: false, maxQuotePerSwap: "25000000000", maxStockPerSwap: "15300000000" },
    tickers: ["NVDA"],
    stocks: {
      NVDA: {
        ticker: "NVDA",
        stockToken: MNVDA,
        stockTokenId: "0.0.5249538",
        stockSymbol: "mNVDA",
        stockDecimals: 8,
        stockOracle: ORACLE,
        uiCompanion: H(0x0c0003),
        pool: POOL,
        currency0: MUSDT,
        currency1: MNVDA,
        stockIsCurrency0: false,
        addedAtBlock: D_START + 2,
      },
    },
  });
  const hplan = planChain(hedera, hd, { ...env, INDEXER_CONFIRMATIONS: undefined });
  const hctx = { chainId: 296, roles: hplan.roles, pools: hplan.pools, feedAssets: hplan.feedAssets, bot: hplan.bot, noiseTrader: hplan.noiseTrader };
  const sqrt180 = sqrtPriceX96FromPriceE8(180_00000000n, false, 8);

  it("plans one address stream per start block and no PoolManager init stream", () => {
    expect(hplan.streams.map((s) => s.key)).toEqual([`logs@${D_START}`, `logs@${D_START + 2}`]);
    expect(hplan.streams[1]!.addresses).toEqual([ORACLE, POOL]);
    expect(hplan.pools.get(POOL.toLowerCase())).toEqual({ ticker: "NVDA", stockIsCurrency0: false, stockDecimals: 8 });
    expect(hplan.rpcUrl).toBe("https://testnet.hashio.io/api");
  });

  it("decodes pool Initialize / Mint / Swap and the HBAR oracle; stock amounts in 18 decimals", () => {
    const b = D_START + 10;
    const logs = [
      log(POOL, encodeEventTopics({ abi: V3_POOL_EVENTS, eventName: "Initialize" }) as Hex[], encodeAbiParameters([{ type: "uint160" }, { type: "int24" }], [sqrt180, 0]), b, tx(1)),
      log(
        POOL,
        encodeEventTopics({ abi: V3_POOL_EVENTS, eventName: "Mint", args: { owner: H(0x13f618), tickLower: -887220, tickUpper: 887220 } }) as Hex[],
        encodeAbiParameters([{ type: "address" }, { type: "uint128" }, { type: "uint256" }, { type: "uint256" }], [H(0x13f618), 10n ** 12n, 500_000_000_000n, 2_777_77777777n]),
        b,
        tx(2),
      ),
      // bot buys 1 mNVDA for 180.54 mUSDT: pool receives mUSDT (token0 +), pays mNVDA (token1 -)
      log(
        POOL,
        encodeEventTopics({ abi: V3_POOL_EVENTS, eventName: "Swap", args: { sender: H(0x159398), recipient: BOT } }) as Hex[],
        encodeAbiParameters(
          [{ type: "int256" }, { type: "int256" }, { type: "uint160" }, { type: "uint128" }, { type: "int24" }],
          [180_540_000n, -1_00000000n, sqrt180, 10n ** 12n, 0],
        ),
        b + 1,
        tx(3),
      ),
      log(
        HBAR_ORACLE,
        encodeEventTopics({ abi: MOCK_ORACLE_EVENTS, eventName: "PriceUpdated", args: { roundId: 1n } }) as Hex[],
        encodeAbiParameters([{ type: "int256" }, { type: "uint256" }], [4_750_000n, BigInt(T)]),
        b + 1,
        tx(4),
      ),
    ];
    const rows = decodeChunk(hctx, logs, timesFor(logs));
    expect(rows.inits).toHaveLength(1);
    expect(Number(rows.inits![0]!.priceE8)).toBeCloseTo(180_00000000, -1);
    expect(rows.inits![0]!.poolId).toBe(POOL.toLowerCase());
    expect(rows.liquidity![0]).toMatchObject({ ticker: "NVDA", liquidityDelta: "1000000000000", amount0: "-500000000000", amount1: "-277777777777" });
    expect(rows.swaps![0]).toMatchObject({
      poolId: POOL.toLowerCase(),
      side: "BUY",
      trader: BOT,
      traderLabel: "bot",
      quoteAmount: "180540000",
      stockAmount: "1000000000000000000",
      amount1: "-100000000",
    });
    expect(Number(rows.swaps![0]!.priceE8)).toBeCloseTo(180_00000000, -1);
    expect(rows.oracle![0]).toMatchObject({ kind: "mock-eth", ticker: "HBAR", priceE8: "4750000" });
  });
});

describe("feed oracles from feed/oracles.json", () => {
  it("reads the addresses and start blocks the feed launcher records", async () => {
    const { feedOraclesFromFile } = await import("../src/config");
    const { mkdtempSync, writeFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = await import("node:path");
    const file = path.join(mkdtempSync(path.join(tmpdir(), "feed-")), "oracles.json");
    writeFileSync(file, JSON.stringify({ "84532": { address: FEED.toLowerCase(), fromBlock: 123 } }));
    expect(feedOraclesFromFile(file).get(84532)).toEqual({ address: getAddress(FEED), fromBlock: 123 });
    expect(feedOraclesFromFile(path.join(tmpdir(), "missing-oracles.json")).size).toBe(0);
  });
});
