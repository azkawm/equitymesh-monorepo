import { loadDeployment } from "@equitymesh/core/deployments";
import { priceE8FromSqrtPriceX96 } from "@equitymesh/core/price";
import { parseArgs } from "node:util";
import { concatHex, createPublicClient, encodeFunctionData, http, numberToHex, parseEventLogs, parseAbi, type Address } from "viem";
import { baseSepolia } from "viem/chains";
import { oracleAbi, quoterAbi, readSlot0, routerAbi, SAUCER, walletClientFor } from "./chain";
import { CHAIN_ID, hbar, makeContext, planReport, runSteps, STEPS, type Ctx } from "./deploy";
import { loadEnv, type HederaEnv } from "./env";
import { formatHbar, LP_FEE, parseUsdE8, QUOTE_UNIT, STOCK_UNIT } from "./plan";

const USAGE = `EquityMesh on Hedera testnet (SaucerSwap V2)

  npm run plan                       read-only: accounts, fees, what each step will do, HBAR budget
  npm run deploy                     broadcast every pending step, in order (resumable)
  npm run deploy -- --only tokens    broadcast one step;  --until pool: every pending step up to pool
  npm run smoke                      read-only check of the deployed pool (price, quotes)
  npm run smoke -- --broadcast       + a $100 buy by the noise trader through the SaucerSwap router

options: --ticker NVDA (default)  --price 181.25 (start price; default: the Base Sepolia MockOracle)
steps:   ${STEPS.map((s) => s.name).join(", ")}`;

async function referencePriceE8(env: HederaEnv, ticker: string): Promise<bigint> {
  const d = loadDeployment(84532);
  const s = d.stocks[ticker];
  if (!s) throw new Error(`${ticker} is not deployed on Base Sepolia: pass --price`);
  const c = createPublicClient({ chain: baseSepolia, transport: http(env.BASE_SEPOLIA_RPC_URL) });
  const [, answer] = await c.readContract({ address: s.stockOracle, abi: oracleAbi, functionName: "latestRoundData" });
  if (answer <= 0n) throw new Error("reference oracle returned a non-positive price: pass --price");
  return answer;
}

const path = (a: Address, b: Address) => concatHex([a, numberToHex(LP_FEE, { size: 3 }), b]);

async function smoke(ctx: Ctx) {
  const d = loadDeployment(CHAIN_ID);
  if (d.venueType !== "saucerswap-v2") throw new Error("296.json is not a SaucerSwap deployment");
  const s = d.stocks[ctx.state.ticker]!;
  const { sqrtPriceX96 } = await readSlot0(ctx.pub, s.pool);
  const poolE8 = priceE8FromSqrtPriceX96(sqrtPriceX96, s.stockIsCurrency0, s.stockDecimals);
  const [, oracleE8] = await ctx.pub.readContract({ address: s.stockOracle, abi: oracleAbi, functionName: "latestRoundData" });
  ctx.log(`pool price ${Number(poolE8) / 1e8} USD, oracle ${Number(oracleE8) / 1e8} USD`);
  // quotes = the router swap simulated from the noise trader: SaucerSwap's QuoterV2 is not associated with
  // our tokens (TOKEN_NOT_ASSOCIATED_TO_ACCOUNT), the trader is (see bot/src/chain/saucer.ts quoteSaucer)
  const trader = ctx.w.noise.account.address;
  const quote = async (from: Address, to: Address, amountIn: bigint) =>
    (
      await ctx.pub.simulateContract({
        account: trader,
        address: d.saucerswap.swapRouter,
        abi: routerAbi,
        functionName: "exactInput",
        args: [{ path: path(from, to), recipient: trader, deadline: BigInt(Math.floor(Date.now() / 1000) + 600), amountIn, amountOutMinimum: 0n }],
      })
    ).result;
  const buyOut = await quote(d.quoteToken, s.stockToken, 1_000n * QUOTE_UNIT);
  const sellOut = await quote(s.stockToken, d.quoteToken, STOCK_UNIT);
  ctx.log(`quote: $1,000 mUSDT -> ${Number(buyOut) / 1e8} m${s.ticker}; 1 m${s.ticker} -> ${Number(sellOut) / 1e6} mUSDT`);
  if (!ctx.broadcast) return;

  const amountIn = 100n * QUOTE_UNIT;
  const expected = await quote(d.quoteToken, s.stockToken, amountIn);
  const noise = ctx.w.noise.account;
  const data = encodeFunctionData({
    abi: routerAbi,
    functionName: "exactInput",
    args: [{ path: path(d.quoteToken, s.stockToken), recipient: noise.address, deadline: BigInt(Math.floor(Date.now() / 1000) + 300), amountIn, amountOutMinimum: (expected * 99n) / 100n }],
  });
  const est = await ctx.pub.estimateGas({ account: noise, to: d.saucerswap.swapRouter, data });
  const gas = (est * 13n) / 10n;
  const hash = await walletClientFor(ctx.env, noise).sendTransaction({ to: d.saucerswap.swapRouter, data, gas });
  const r = await ctx.pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  const swap = parseEventLogs({
    abi: parseAbi(["event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)"]),
    logs: r.logs,
  })[0];
  ctx.log(`swap ${r.status}: ${hash}`);
  ctx.log(`  gas used ${r.gasUsed} (limit ${gas}; estimate ${est}) -> set the bot's Hedera swapGas from this`);
  if (swap) ctx.log(`  pool deltas amount0 ${swap.args.amount0}, amount1 ${swap.args.amount1}`);
  ctx.log(`  explorer: https://hashscan.io/testnet/transaction/${hash}`);
}

async function main() {
  const { values } = parseArgs({
    options: {
      broadcast: { type: "boolean", default: false },
      smoke: { type: "boolean", default: false },
      only: { type: "string" },
      until: { type: "string" },
      ticker: { type: "string", default: "NVDA" },
      price: { type: "string" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) return console.log(USAGE);
  const ticker = values.ticker!.toUpperCase();
  if (!/^[A-Z0-9]{1,8}$/.test(ticker)) throw new Error(`bad ticker ${ticker}`);
  const env = loadEnv();
  const priceE8 = values.price ? parseUsdE8(values.price) : await referencePriceE8(env, ticker);
  const ctx = await makeContext(env, { ticker, priceE8, broadcast: values.broadcast!, log: (m) => console.log(m) });

  if (values.smoke) return smoke(ctx);

  let steps = STEPS;
  for (const name of [values.only, values.until].filter(Boolean) as string[]) {
    if (!STEPS.some((s) => s.name === name)) throw new Error(`unknown step "${name}" (${STEPS.map((s) => s.name).join(", ")})`);
  }
  if (values.only) steps = STEPS.filter((s) => s.name === values.only);
  else if (values.until) steps = STEPS.slice(0, STEPS.findIndex((s) => s.name === values.until) + 1);

  console.log(`Hedera testnet, ${ticker} start price ${Number(ctx.amounts.priceE8) / 1e8} USD, HBAR ${Number(ctx.nativeE8) / 1e8} USD, gas price ${ctx.gasPrice / 10n ** 10n} tinybar`);
  console.log(`wallets: deployer ${ctx.w.deployer.account.address}, bot ${ctx.w.bot.account.address}, noise ${ctx.w.noise.account.address}\n`);
  const { pending, total } = await planReport(ctx, steps);
  console.log(`\npending: ${pending.map((s) => s.name).join(", ") || "nothing"}; upper-bound cost ${formatHbar(total)} (~$${(hbar(total) * Number(ctx.nativeE8) / 1e8).toFixed(2)})`);
  if (!values.broadcast) {
    if (pending.length) console.log(`plan only: nothing was sent. Broadcast with: npm run deploy${values.only ? ` -- --only ${values.only}` : values.until ? ` -- --until ${values.until}` : ""}`);
    return;
  }
  if (!pending.length) return;
  console.log("\nbroadcasting:");
  await runSteps(ctx, pending);
  console.log("\ndone.");
}

main().then(
  () => process.exit(0),
  (err: Error) => {
    console.error(`error: ${err.message}`);
    process.exit(1);
  },
);
