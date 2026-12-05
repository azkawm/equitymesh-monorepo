import { encodeAbiParameters, erc20Abi, formatEther, stringToHex, type Hex } from "viem";
import { priceE8FromSqrtPriceX96 } from "@equitymesh/core/price";
import { hookAbi, quoterAbi, routerAbi, stateViewAbi } from "../chain/abis";
import { makePublicClient, makeWalletClient, type VenuePublicClient, type VenueWalletClient } from "../chain/clients";
import { describeRevert } from "../chain/errors";
import { apiPriceSource, type PriceSource } from "../price/priceApi";
import { gwei, pct, units } from "../util/format";
import type { NoiseChain, NoiseConfig, NoisePoolConfig } from "./config";
import type { PushOutcome } from "./cycle";
import { planNoise, randomInt, randomPushBps } from "./plan";

/** Same tag as script/PriceShock.s.sol; the indexer labels these swaps "noise" by the sender anyway. */
export const NOISE_TAG: Hex = stringToHex("equitymesh-noise-trader", { size: 32 });
const HOOK_DATA: Hex = encodeAbiParameters([{ type: "bytes32" }], [NOISE_TAG]);
const DEADLINE_SEC = 300n;
const RECEIPT_TIMEOUT_MS = 180_000;

export type Log = (line: string) => void;

const SKIPPED: PushOutcome = { kind: "skipped" };

/**
 * One chain: pushes one random stock's pool 3.5-4.5% (configurable) away from the reference price.
 * The cycle (cycle.ts) calls tick() on the chains in turn, one push at a time.
 */
export class ChainNoise {
  private readonly publicClient: VenuePublicClient;
  private readonly walletClient: VenueWalletClient | null;
  private readonly prices = new Map<string, PriceSource>();
  /** a sent transaction whose receipt never arrived: nothing else is sent on this chain until it resolves */
  private pending: Hex | null = null;
  private lowEthWarned = false;

  constructor(
    private readonly chain: NoiseChain,
    private readonly config: NoiseConfig,
    private readonly log: Log,
    private readonly rand: () => number = Math.random,
  ) {
    this.publicClient = makePublicClient(chain);
    this.walletClient = config.account ? makeWalletClient(chain, config.account) : null;
    for (const p of chain.pools) {
      this.prices.set(
        p.ticker,
        apiPriceSource({ format: "equity-oracle", baseUrl: config.priceApiBaseUrl, exchange: config.env.PRICE_API_EXCHANGE, ticker: p.ticker }),
      );
    }
  }

  get name(): string {
    return this.chain.name;
  }

  /** One push attempt on a random stock. Never throws: every problem is logged and the cycle goes on. */
  async tick(): Promise<PushOutcome> {
    const pool = this.chain.pools[randomInt(0, this.chain.pools.length - 1, this.rand)]!;
    const tag = `${this.chain.name} ${pool.ticker}`;
    try {
      return await this.push(pool, tag);
    } catch (err) {
      this.log(`${tag} | error: ${describeRevert(err)}`);
      return SKIPPED;
    }
  }

  /**
   * The stock's pool mid price here (quote per stock, 8 decimals), or null when it is not deployed on this
   * chain. `blockNumber` pins the read (load-balanced RPCs can otherwise answer from a node a block behind).
   */
  async midPriceE8(ticker: string, blockNumber?: bigint): Promise<bigint | null> {
    const pool = this.chain.pools.find((p) => p.ticker === ticker);
    if (!pool) return null;
    const d = pool.deployment;
    const [sqrtPriceX96] = await this.publicClient.readContract({
      address: d.stateView,
      abi: stateViewAbi,
      functionName: "getSlot0",
      args: [d.poolId],
      ...(blockNumber === undefined ? {} : { blockNumber }),
    });
    return priceE8FromSqrtPriceX96(sqrtPriceX96, d.stockIsCurrency0);
  }

  private skip(line: string): PushOutcome {
    this.log(line);
    return SKIPPED;
  }

  private async push(pool: NoisePoolConfig, tag: string): Promise<PushOutcome> {
    const { env, account } = this.config;
    if (!account) return SKIPPED;
    const trader = account.address;

    if (this.pending) {
      const receipt = await this.publicClient.getTransactionReceipt({ hash: this.pending }).catch(() => null);
      if (!receipt) return this.skip(`${tag} | skip: earlier tx ${this.pending} still has no receipt`);
      this.log(`${tag} | earlier tx ${this.pending} resolved: ${receipt.status}`);
      this.pending = null;
    }

    const [gasPrice, ethBalance] = await Promise.all([this.publicClient.getGasPrice(), this.publicClient.getBalance({ address: trader })]);
    if (ethBalance < this.config.minEthWei) {
      if (!this.lowEthWarned) this.log(`${tag} | WARNING: noise wallet has ${formatEther(ethBalance)} ETH (< ${env.NOISE_MIN_ETH}); pushes paused on this chain`);
      this.lowEthWarned = true;
      return SKIPPED;
    }
    this.lowEthWarned = false;
    if (gasPrice > this.config.maxGasPriceWei) return this.skip(`${tag} | skip: gas ${gwei(gasPrice)} > cap ${env.NOISE_MAX_GAS_GWEI} gwei`);

    const ref = await this.prices.get(pool.ticker)!();
    const ageSec = Math.floor(Date.now() / 1000) - Number(ref.calculatedAt);
    if (ageSec > env.MAX_API_PRICE_AGE_SEC) return this.skip(`${tag} | skip: reference price is ${ageSec}s old`);

    const d = pool.deployment;
    const [slot0, liquidity, paused, limits, quoteBal, stockBal] = await this.publicClient.multicall({
      allowFailure: false,
      contracts: [
        { address: d.stateView, abi: stateViewAbi, functionName: "getSlot0", args: [d.poolId] },
        { address: d.stateView, abi: stateViewAbi, functionName: "getLiquidity", args: [d.poolId] },
        { address: d.hook, abi: hookAbi, functionName: "paused" },
        { address: d.hook, abi: hookAbi, functionName: "swapLimits", args: [d.poolId] },
        { address: d.quoteToken, abi: erc20Abi, functionName: "balanceOf", args: [trader] },
        { address: d.stockToken, abi: erc20Abi, functionName: "balanceOf", args: [trader] },
      ],
    });
    if (paused) return this.skip(`${tag} | skip: hook paused`);

    const [sqrtPriceX96, , , lpFee] = slot0;
    const [max0, max1] = limits;
    const poolState = {
      sqrtPriceX96,
      liquidity,
      lpFee,
      stockIsCurrency0: d.stockIsCurrency0,
      maxQuotePerSwap: d.stockIsCurrency0 ? max1 : max0,
      maxStockPerSwap: d.stockIsCurrency0 ? max0 : max1,
    };
    const beforeE8 = priceE8FromSqrtPriceX96(sqrtPriceX96, d.stockIsCurrency0);
    const pushBps = randomPushBps(env.NOISE_MIN_PUSH_BPS, env.NOISE_MAX_PUSH_BPS, this.rand);
    const plan = planNoise(poolState, { quote: quoteBal, stock: stockBal }, ref.priceE8, pushBps, beforeE8);
    if (plan.action === "SKIP") return this.skip(`${tag} | skip: ${plan.reason} (${plan.detail})`);

    const fmtIn = plan.stockIn ? `${units(plan.amountIn, 18, 4)} ${d.stockSymbol}` : `${units(plan.amountIn, 6, 2)} ${d.quoteSymbol}`;
    const head = `${tag} | push ${pct(plan.pushBps)} vs ref ${units(ref.priceE8, 8, 2)} | pool ${units(beforeE8, 8, 2)} -> ${units(plan.targetE8, 8, 2)}${plan.capped ? " (capped)" : ""} | in ${fmtIn}`;

    // Live quote through the hook, then a simulation from the noise wallet: nothing is sent if it would revert.
    const { result: quoted } = await this.publicClient.simulateContract({
      address: d.quoter,
      abi: quoterAbi,
      functionName: "quoteExactInputSingle",
      args: [{ poolKey: pool.poolKey, zeroForOne: plan.zeroForOne, exactAmount: plan.amountIn, hookData: "0x" }],
    });
    const minOut = (quoted[0] * BigInt(10_000 - env.NOISE_SLIPPAGE_BPS)) / 10_000n;
    const deadline = BigInt(Math.floor(Date.now() / 1000)) + DEADLINE_SEC;
    const { request } = await this.publicClient.simulateContract({
      account,
      address: d.router,
      abi: routerAbi,
      functionName: "swapExactInputSingle",
      args: [pool.poolKey, plan.zeroForOne, plan.amountIn, minOut, deadline, HOOK_DATA],
    });

    if (env.NOISE_MODE !== "live" || !this.walletClient) {
      this.log(`${head} | DRY (simulated ok)`);
      return { kind: "simulated", ticker: pool.ticker };
    }

    const hash = await this.walletClient.writeContract(request);
    this.pending = hash;
    const receipt = await this.publicClient.waitForTransactionReceipt({ hash, timeout: RECEIPT_TIMEOUT_MS }).catch(() => null);
    if (!receipt) return this.skip(`${head} | tx ${hash} sent, no receipt yet (checked before the next push here)`);
    this.pending = null;
    if (receipt.status !== "success") return this.skip(`${head} | tx ${hash} REVERTED`);

    // the price right after OUR swap (its block), best effort: the push is done even if this read fails
    const afterE8 = await this.midPriceE8(pool.ticker, receipt.blockNumber).catch(() => null);
    this.log(`${head} | pool now ${afterE8 === null ? "?" : units(afterE8, 8, 2)} | tx ${hash}`);
    return { kind: "sent", ticker: pool.ticker };
  }
}
