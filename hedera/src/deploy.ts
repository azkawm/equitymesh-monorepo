import {
  AccountAllowanceApproveTransaction,
  AccountCreateTransaction,
  Hbar,
  TokenAssociateTransaction,
  TokenCreateTransaction,
  TokenId,
  TokenSupplyType,
  TokenType,
  TransferTransaction,
  type Client,
} from "@hashgraph/sdk";
import { saucerChainDeploymentSchema, loadDeployment } from "@equitymesh/core/deployments";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { encodeDeployData, encodeFunctionData, getAddress, zeroAddress, type Address, type Hex } from "viem";
import {
  artifact,
  erc20Abi,
  factoryAbi,
  longZero,
  Mirror,
  poolAbi,
  positionManagerAbi,
  publicClientFor,
  SAUCER,
  sdkClient,
  walletClientFor,
  wallets,
  type HederaPublicClient,
  type Wallet,
} from "./chain";
import { CONTRACTS_DIR, HEDERA_ROOT, type HederaEnv } from "./env";
import {
  amountsFor,
  feeValueWeibar,
  formatHbar,
  hbarPriceE8,
  LP_FEE,
  MAX_TICK,
  MIN_TICK,
  mintAmounts,
  poolOrder,
  QUOTE_DECIMALS,
  QUOTE_INITIAL_SUPPLY,
  startSqrtPriceX96,
  STOCK_DECIMALS,
  TICK_SPACING,
  TINYBAR_PER_HBAR,
  WEIBAR_PER_TINYBAR,
  weibarToTinybar,
  type Amounts,
  type ExchangeRate,
} from "./plan";

export const CHAIN_ID = 296;
const MAX_ALLOWANCE = 2n ** 63n - 1n; // HTS allowances are int64
const STATE_FILE = path.join(HEDERA_ROOT, "state", `${CHAIN_ID}.json`);
const DEPLOYMENT_FILE = path.join(CONTRACTS_DIR, "deployments", `${CHAIN_ID}.json`);

// ---------------------------------------------------------------------------------------------
// resumable state: hedera/state/296.json (git-ignored). Every step also checks the chain, so a
// lost state file only costs lookups, except for HTS token ids (recorded here once created).
// ---------------------------------------------------------------------------------------------

export interface DeployState {
  chainId: number;
  ticker: string;
  /** start price, frozen by the first broadcast so re-runs stay consistent */
  priceE8?: string;
  startBlock?: number;
  accounts: Partial<Record<Wallet["name"], string>>;
  tokens: { quote?: { id: string; address: Address }; stock?: { id: string; address: Address } };
  oracles: { stock?: Address; native?: Address };
  companion?: Address;
  pool?: Address;
  associated: Record<string, true>;
  txs: { step: string; what: string; ref: string; at: string }[];
}

function loadState(ticker: string): DeployState {
  if (existsSync(STATE_FILE)) return JSON.parse(readFileSync(STATE_FILE, "utf8")) as DeployState;
  return { chainId: CHAIN_ID, ticker, accounts: {}, tokens: {}, oracles: {}, associated: {}, txs: [] };
}

// ---------------------------------------------------------------------------------------------
// context
// ---------------------------------------------------------------------------------------------

export interface Ctx {
  env: HederaEnv;
  w: ReturnType<typeof wallets>;
  pub: HederaPublicClient;
  mirror: Mirror;
  rate: ExchangeRate;
  gasPrice: bigint;
  state: DeployState;
  amounts: Amounts;
  nativeE8: bigint;
  broadcast: boolean;
  log: (msg: string) => void;
}

export async function makeContext(env: HederaEnv, o: { ticker: string; priceE8: bigint; broadcast: boolean; log: (m: string) => void }): Promise<Ctx> {
  const state = loadState(o.ticker);
  if (state.ticker !== o.ticker) throw new Error(`state file is for ${state.ticker}, not ${o.ticker}`);
  const pub = publicClientFor(env);
  const mirror = new Mirror(env.HEDERA_MIRROR_URL);
  const [rate, gasPrice] = await Promise.all([mirror.exchangeRate(), pub.getGasPrice()]);
  const priceE8 = state.priceE8 ? BigInt(state.priceE8) : o.priceE8;
  if (state.priceE8 && BigInt(state.priceE8) !== o.priceE8) {
    o.log(`note: using the start price frozen in the state file (${Number(priceE8) / 1e8} USD), not ${Number(o.priceE8) / 1e8}`);
  }
  return { env, w: wallets(env), pub, mirror, rate, gasPrice, state, amounts: amountsFor(priceE8), nativeE8: hbarPriceE8(rate), broadcast: o.broadcast, log: o.log };
}

function save(ctx: Ctx) {
  mkdirSync(path.dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(ctx.state, null, 2) + "\n");
}

function record(ctx: Ctx, step: string, what: string, ref: string) {
  ctx.state.txs.push({ step, what, ref, at: new Date().toISOString() });
  save(ctx);
  ctx.log(`    ${what}: ${ref}`);
}

const usdToTinybars = (cents: number, rate: ExchangeRate) =>
  BigInt(Math.ceil((cents * 1e8 * rate.hbar_equivalent) / rate.cent_equivalent));

/** Hedera charges at least 80% of the gas limit: cost the full limit as the upper bound. */
const gasTinybars = (ctx: Ctx, gas: bigint) => weibarToTinybar(gas * ctx.gasPrice);

function accountId(ctx: Ctx, name: Wallet["name"]): string {
  const id = ctx.state.accounts[name];
  if (!id) throw new Error(`${name} has no Hedera account yet (run the "accounts" step)`);
  return id;
}

async function withClient<T>(ctx: Ctx, name: Wallet["name"], fn: (c: Client) => Promise<T>): Promise<T> {
  const c = sdkClient(accountId(ctx, name), ctx.w[name]);
  try {
    return await fn(c);
  } finally {
    c.close();
  }
}

/**
 * EVM transaction through the relay. Gas: the relay's estimate +30%, at least `floor`. When the
 * estimate fails, an eth_call finds the revert reason; if the call succeeds (estimates for HTS
 * system-contract calls can fail spuriously), `floor` is used.
 *
 * `unsimulatable`: revert reasons that only the relay's simulator produces for this call; the
 * transaction is then sent anyway with `floor`. Minting a SaucerSwap position mints the LP NFT and
 * transfers it in the same call: the simulator does not know the new serial and answers
 * INVALID_NFT_ID. If the real transaction reverts it costs the gas only (the value is returned).
 */
async function sendEvm(
  ctx: Ctx,
  from: Wallet,
  step: string,
  what: string,
  tx: { to?: Address; data: Hex; value?: bigint },
  floor: bigint,
  unsimulatable: string[] = [],
) {
  const wallet = walletClientFor(ctx.env, from.account);
  let gas = floor;
  try {
    const est = await ctx.pub.estimateGas({ account: from.account, to: tx.to, data: tx.data, value: tx.value });
    gas = (est * 13n) / 10n > floor ? (est * 13n) / 10n : floor;
  } catch (err) {
    await ctx.pub.call({ account: from.account, to: tx.to, data: tx.data, value: tx.value }).catch((callErr: Error) => {
      const known = unsimulatable.find((u) => callErr.message.includes(u));
      if (!known) throw new Error(`${what} would revert: ${callErr.message.split("\n")[0]}`);
      ctx.log(`    (the relay cannot simulate this call: ${known}; sending with gas ${floor})`);
    });
    ctx.log(`    (gas estimate failed: ${(err as Error).message.split("\n")[0]}; using ${floor})`);
  }
  const hash = await wallet.sendTransaction({ to: tx.to ?? null, data: tx.data, value: tx.value ?? 0n, gas });
  const r = await ctx.pub.waitForTransactionReceipt({ hash, timeout: 180_000 });
  if (r.status !== "success") throw new Error(`${what} reverted: ${hash}`);
  record(ctx, step, `${what} (gas ${r.gasUsed}/${gas})`, hash);
  return r;
}

// ---------------------------------------------------------------------------------------------
// steps
// ---------------------------------------------------------------------------------------------

export interface StepStatus {
  done: boolean;
  /** what the step will do (pending) or found (done) */
  detail: string;
  /** upper-bound cost in tinybars when pending */
  cost?: bigint;
}

export interface Step {
  name: string;
  title: string;
  status(ctx: Ctx): Promise<StepStatus>;
  run(ctx: Ctx): Promise<void>;
}

const wantHbar = (ctx: Ctx, name: "bot" | "noise") =>
  BigInt(Math.round((name === "bot" ? ctx.env.HEDERA_BOT_HBAR : ctx.env.HEDERA_NOISE_HBAR) * 1e8));

const accounts: Step = {
  name: "accounts",
  title: "Hedera accounts: deployer (faucet), bot and noise trader (created with their EVM alias, topped up with HBAR)",
  async status(ctx) {
    const notes: string[] = [];
    let cost = 0n;
    let done = true;
    const dep = await ctx.mirror.account(ctx.w.deployer.account.address);
    if (!dep) {
      done = false;
      notes.push(`deployer ${ctx.w.deployer.account.address} does not exist on Hedera testnet: fund it from the faucet (portal.hedera.com/faucet) first`);
    } else {
      ctx.state.accounts.deployer = dep.account;
      notes.push(`deployer ${dep.account} has ${formatHbar(BigInt(dep.balance.balance))}${dep.key ? "" : " (hollow: completed by its first transaction)"}`);
    }
    for (const name of ["bot", "noise"] as const) {
      const a = await ctx.mirror.account(ctx.w[name].account.address);
      const want = wantHbar(ctx, name);
      if (!a) {
        done = false;
        cost += want + usdToTinybars(5, ctx.rate);
        notes.push(`${name}: create account with alias ${ctx.w[name].account.address} and ${formatHbar(want)}`);
        continue;
      }
      ctx.state.accounts[name] = a.account;
      const bal = BigInt(a.balance.balance);
      if (bal < want / 2n) {
        done = false;
        cost += want - bal;
        notes.push(`${name} ${a.account}: top up ${formatHbar(bal)} -> ${formatHbar(want)}`);
      } else notes.push(`${name} ${a.account}: ${formatHbar(bal)}`);
    }
    return { done, detail: notes.join("; "), cost };
  },
  async run(ctx) {
    const st = await this.status(ctx);
    if (!ctx.state.accounts.deployer) throw new Error(st.detail);
    save(ctx);
    for (const name of ["bot", "noise"] as const) {
      const w = ctx.w[name];
      const want = wantHbar(ctx, name);
      const existing = await ctx.mirror.account(w.account.address);
      if (!existing) {
        const id = await withClient(ctx, "deployer", async (c) => {
          const tx = await new AccountCreateTransaction()
            .setECDSAKeyWithAlias(w.sdkKey.publicKey)
            .setInitialBalance(Hbar.fromTinybars(want.toString()))
            .setMaxAutomaticTokenAssociations(-1)
            .setAccountMemo(`EquityMesh ${name}`)
            .freezeWith(c);
          await tx.sign(w.sdkKey); // the alias key must sign
          const receipt = await (await tx.execute(c)).getReceipt(c);
          return receipt.accountId!.toString();
        });
        ctx.state.accounts[name] = id;
        record(ctx, "accounts", `${name} account created`, id);
      } else if (BigInt(existing.balance.balance) < want / 2n) {
        const top = want - BigInt(existing.balance.balance);
        const status = await withClient(ctx, "deployer", async (c) => {
          const tx = new TransferTransaction()
            .addHbarTransfer(accountId(ctx, "deployer"), Hbar.fromTinybars((-top).toString()))
            .addHbarTransfer(existing.account, Hbar.fromTinybars(top.toString()));
          return (await (await tx.execute(c)).getReceipt(c)).status.toString();
        });
        ctx.state.accounts[name] = existing.account;
        record(ctx, "accounts", `${name} topped up by ${formatHbar(top)}`, status);
      } else {
        ctx.state.accounts[name] = existing.account;
      }
    }
    save(ctx);
  },
};

const tokens: Step = {
  name: "tokens",
  title: "HTS tokens: mUSDT (6 decimals) and m<TICKER> (8 decimals), treasury + admin/supply key = deployer",
  async status(ctx) {
    const t = ctx.state.tokens;
    if (t.quote && t.stock) return { done: true, detail: `mUSDT ${t.quote.id}, m${ctx.state.ticker} ${t.stock.id}` };
    const n = (t.quote ? 0 : 1) + (t.stock ? 0 : 1);
    return {
      done: false,
      detail: `create ${[!t.quote && `mUSDT (${QUOTE_INITIAL_SUPPLY / 10n ** 6n} supply)`, !t.stock && `m${ctx.state.ticker} (${ctx.amounts.stockInitialSupply / 10n ** 8n} supply)`].filter(Boolean).join(" and ")}`,
      cost: usdToTinybars(100 * n, ctx.rate),
    };
  },
  async run(ctx) {
    const create = async (symbol: string, name: string, decimals: number, supply: bigint) =>
      withClient(ctx, "deployer", async (c) => {
        const key = ctx.w.deployer.sdkKey.publicKey;
        const tx = new TokenCreateTransaction()
          .setTokenName(name)
          .setTokenSymbol(symbol)
          .setDecimals(decimals)
          .setInitialSupply(Number(supply))
          .setTreasuryAccountId(accountId(ctx, "deployer"))
          .setAdminKey(key)
          .setSupplyKey(key)
          .setTokenType(TokenType.FungibleCommon)
          .setSupplyType(TokenSupplyType.Infinite)
          .setTokenMemo("EquityMesh testnet mock token")
          .setMaxTransactionFee(new Hbar(60));
        const receipt = await (await tx.execute(c)).getReceipt(c);
        const id = receipt.tokenId!.toString();
        return { id, address: longZero(id) };
      });
    if (!ctx.state.tokens.quote) {
      ctx.state.tokens.quote = await create("mUSDT", "Mock USDT", QUOTE_DECIMALS, QUOTE_INITIAL_SUPPLY);
      record(ctx, "tokens", "mUSDT created", `${ctx.state.tokens.quote.id} ${ctx.state.tokens.quote.address}`);
    }
    if (!ctx.state.tokens.stock) {
      const t = ctx.state.ticker;
      ctx.state.tokens.stock = await create(`m${t}`, `Mock ${t}`, STOCK_DECIMALS, ctx.amounts.stockInitialSupply);
      record(ctx, "tokens", `m${t} created`, `${ctx.state.tokens.stock.id} ${ctx.state.tokens.stock.address}`);
    }
  },
};

function tokenIds(ctx: Ctx) {
  const { quote, stock } = ctx.state.tokens;
  if (!quote || !stock) throw new Error(`tokens not created yet (run the "tokens" step)`);
  return { quote, stock };
}

/** (wallet, token) pairs that must be associated before tokens can move */
function associationPairs(ctx: Ctx): { name: Wallet["name"]; token: string }[] {
  const { quote, stock } = ctx.state.tokens;
  const fungible = [quote?.id, stock?.id].filter((x): x is string => !!x);
  return [
    ...(["bot", "noise"] as const).flatMap((name) => fungible.map((token) => ({ name, token }))),
    { name: "deployer" as const, token: SAUCER.lpNft.id },
  ];
}

const associate: Step = {
  name: "associate",
  title: "token associations: bot + noise trader with mUSDT and the stock, deployer with the SaucerSwap LP NFT",
  async status(ctx) {
    const missing: string[] = [];
    for (const p of associationPairs(ctx)) {
      const id = ctx.state.accounts[p.name];
      const key = `${p.name}:${p.token}`;
      if (ctx.state.associated[key] || (id && (await ctx.mirror.isAssociated(id, p.token)))) continue;
      missing.push(key);
    }
    if (!ctx.state.tokens.quote || !ctx.state.tokens.stock) missing.push("(+ the new tokens, after the tokens step)");
    return missing.length
      ? { done: false, detail: `associate ${missing.join(", ")}`, cost: usdToTinybars(5 * 5, ctx.rate) }
      : { done: true, detail: "all associated" };
  },
  async run(ctx) {
    tokenIds(ctx);
    for (const p of associationPairs(ctx)) {
      const key = `${p.name}:${p.token}`;
      const id = accountId(ctx, p.name);
      if (ctx.state.associated[key] || (await ctx.mirror.isAssociated(id, p.token))) {
        ctx.state.associated[key] = true;
        continue;
      }
      // the account pays for its own association (this also completes a hollow account)
      const status = await withClient(ctx, p.name, async (c) => {
        const tx = new TokenAssociateTransaction().setAccountId(id).setTokenIds([TokenId.fromString(p.token)]);
        return (await (await tx.execute(c)).getReceipt(c)).status.toString();
      });
      ctx.state.associated[key] = true;
      record(ctx, "associate", `${key} associated`, status);
    }
  },
};

/** measured eth_estimateGas on testnet 2026-12-05: MockOracle ~472k, StockUIMultiplier ~655k */
const DEPLOY_GAS_FLOOR = 800_000n;

const oracles: Step = {
  name: "oracles",
  title: "MockOracle x2: <TICKER> / USD at the start price, HBAR / USD from the network exchange rate (8 decimals)",
  async status(ctx) {
    const o = ctx.state.oracles;
    if (o.stock && o.native) return { done: true, detail: `${ctx.state.ticker}/USD ${o.stock}, HBAR/USD ${o.native}` };
    return {
      done: false,
      detail: `deploy ${ctx.state.ticker}/USD at ${Number(ctx.amounts.priceE8) / 1e8}, HBAR/USD at ${Number(ctx.nativeE8) / 1e8}`,
      cost: 2n * gasTinybars(ctx, DEPLOY_GAS_FLOOR),
    };
  },
  async run(ctx) {
    const a = artifact("MockOracle");
    const owner = ctx.w.deployer.account.address;
    const deploy = async (label: string, answer: bigint) => {
      const data = encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args: [`${label} / USD`, 8, answer, owner] });
      const r = await sendEvm(ctx, ctx.w.deployer, "oracles", `${label}/USD MockOracle`, { data }, DEPLOY_GAS_FLOOR);
      if (!r.contractAddress) throw new Error(`no contract address in the ${label} oracle receipt`);
      return getAddress(r.contractAddress);
    };
    if (!ctx.state.oracles.stock) {
      ctx.state.oracles.stock = await deploy(ctx.state.ticker, ctx.amounts.priceE8);
      save(ctx);
    }
    if (!ctx.state.oracles.native) {
      ctx.state.oracles.native = await deploy("HBAR", ctx.nativeE8);
      save(ctx);
    }
  },
};

const companion: Step = {
  name: "companion",
  title: "StockUIMultiplier: ERC-8056 UI multiplier companion for the HTS stock (owner = deployer)",
  async status(ctx) {
    if (ctx.state.companion) return { done: true, detail: ctx.state.companion };
    return { done: false, detail: "deploy StockUIMultiplier(stock token, deployer)", cost: gasTinybars(ctx, DEPLOY_GAS_FLOOR) };
  },
  async run(ctx) {
    const { stock } = tokenIds(ctx);
    const a = artifact("StockUIMultiplier");
    const data = encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args: [stock.address, ctx.w.deployer.account.address] });
    const r = await sendEvm(ctx, ctx.w.deployer, "companion", "StockUIMultiplier", { data }, DEPLOY_GAS_FLOOR);
    if (!r.contractAddress) throw new Error("no contract address in the companion receipt");
    ctx.state.companion = getAddress(r.contractAddress);
    save(ctx);
  },
};

async function balance(ctx: Ctx, token: Address, owner: Address): Promise<bigint> {
  return ctx.pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [owner] });
}

async function shortfalls(ctx: Ctx) {
  const { quote, stock } = tokenIds(ctx);
  const out: { name: "bot" | "noise"; token: { id: string; address: Address }; amount: bigint }[] = [];
  for (const name of ["bot", "noise"] as const) {
    const who = ctx.w[name].account.address;
    for (const [token, want] of [
      [quote, ctx.amounts.inventoryQuote],
      [stock, ctx.amounts.inventoryStock],
    ] as const) {
      const have = await balance(ctx, token.address, who);
      if (have < want) out.push({ name, token, amount: want - have });
    }
  }
  return out;
}

const distribute: Step = {
  name: "distribute",
  title: "inventory: $100k mUSDT + $100k of the stock to the bot and the noise trader each",
  async status(ctx) {
    if (!ctx.state.tokens.quote || !ctx.state.tokens.stock) return { done: false, detail: "after the tokens step", cost: usdToTinybars(1, ctx.rate) };
    const s = await shortfalls(ctx);
    return s.length
      ? { done: false, detail: s.map((x) => `${x.name} +${x.amount} ${x.token.id}`).join(", "), cost: usdToTinybars(1, ctx.rate) }
      : { done: true, detail: "bot and noise trader hold their inventory" };
  },
  async run(ctx) {
    const s = await shortfalls(ctx);
    if (!s.length) return;
    const dep = accountId(ctx, "deployer");
    const status = await withClient(ctx, "deployer", async (c) => {
      const tx = new TransferTransaction();
      for (const x of s) {
        tx.addTokenTransfer(TokenId.fromString(x.token.id), dep, -Number(x.amount));
        tx.addTokenTransfer(TokenId.fromString(x.token.id), accountId(ctx, x.name), Number(x.amount));
      }
      return (await (await tx.execute(c)).getReceipt(c)).status.toString();
    });
    record(ctx, "distribute", `inventory sent (${s.length} transfers)`, status);
  },
};

/** owner -> spender allowances: deployer to the position manager (mint), bot / noise to the router (swaps) */
function allowancePairs(ctx: Ctx) {
  const { quote, stock } = tokenIds(ctx);
  const pairs: { owner: Wallet["name"]; spender: { id: string; address: string }; token: { id: string; address: Address } }[] = [];
  for (const token of [quote, stock]) {
    pairs.push({ owner: "deployer", spender: SAUCER.positionManager, token });
    pairs.push({ owner: "bot", spender: SAUCER.swapRouter, token });
    pairs.push({ owner: "noise", spender: SAUCER.swapRouter, token });
  }
  return pairs;
}

async function missingAllowances(ctx: Ctx) {
  const out: ReturnType<typeof allowancePairs> = [];
  for (const p of allowancePairs(ctx)) {
    const a = await ctx.pub.readContract({
      address: p.token.address,
      abi: erc20Abi,
      functionName: "allowance",
      args: [ctx.w[p.owner].account.address, p.spender.address as Address],
    });
    if (a < MAX_ALLOWANCE / 2n) out.push(p);
  }
  return out;
}

const allowances: Step = {
  name: "allowances",
  title: "allowances: deployer -> SaucerSwap position manager, bot + noise trader -> SaucerSwap router (both tokens, max)",
  async status(ctx) {
    if (!ctx.state.tokens.quote || !ctx.state.tokens.stock) return { done: false, detail: "after the tokens step", cost: usdToTinybars(6 * 5, ctx.rate) };
    const m = await missingAllowances(ctx);
    return m.length
      ? { done: false, detail: m.map((p) => `${p.owner}->${p.spender.id} ${p.token.id}`).join(", "), cost: usdToTinybars(m.length * 5, ctx.rate) }
      : { done: true, detail: "all set" };
  },
  async run(ctx) {
    for (const p of await missingAllowances(ctx)) {
      const status = await withClient(ctx, p.owner, async (c) => {
        const tx = new AccountAllowanceApproveTransaction().approveTokenAllowance(p.token.id, accountId(ctx, p.owner), p.spender.id, MAX_ALLOWANCE);
        return (await (await tx.execute(c)).getReceipt(c)).status.toString();
      });
      record(ctx, "allowances", `${p.owner} -> ${p.spender.id} for ${p.token.id}`, status);
    }
  },
};

const POOL_GAS_FLOOR = 4_000_000n;
// the mint has no usable estimate (see sendEvm): two HTS transfers, the LP NFT mint and two fresh ticks
const MINT_GAS_FLOOR = 2_000_000n;

async function existingPool(ctx: Ctx): Promise<Address | null> {
  const { quote, stock } = tokenIds(ctx);
  const o = poolOrder(quote.address, stock.address);
  const p = await ctx.pub.readContract({ address: SAUCER.factory.address, abi: factoryAbi, functionName: "getPool", args: [o.token0, o.token1, LP_FEE] });
  return p === zeroAddress ? null : getAddress(p);
}

async function fees(ctx: Ctx) {
  const [poolCreate, mint] = await Promise.all([
    ctx.pub.readContract({ address: SAUCER.factory.address, abi: factoryAbi, functionName: "poolCreateFee" }),
    ctx.pub.readContract({ address: SAUCER.factory.address, abi: factoryAbi, functionName: "mintFee" }),
  ]);
  return { poolCreate: feeValueWeibar(poolCreate, ctx.rate), mint: feeValueWeibar(mint, ctx.rate) };
}

const pool: Step = {
  name: "pool",
  title: "SaucerSwap V2 pool mUSDT / stock, 0.30%, initialised at the start price (pays the pool creation fee, ~$10 in HBAR)",
  async status(ctx) {
    if (ctx.state.tokens.quote && ctx.state.tokens.stock) {
      const p = await existingPool(ctx);
      if (p) {
        ctx.state.pool = p;
        return { done: true, detail: p };
      }
    }
    const f = await fees(ctx);
    return {
      done: false,
      detail: `create + initialise at ${Number(ctx.amounts.priceE8) / 1e8} USD (fee ${formatHbar(weibarToTinybar(f.poolCreate))} incl. 5% buffer, refunded if unused)`,
      cost: weibarToTinybar(f.poolCreate) + gasTinybars(ctx, POOL_GAS_FLOOR),
    };
  },
  async run(ctx) {
    const existing = await existingPool(ctx);
    if (existing) {
      ctx.state.pool = existing;
      save(ctx);
      return;
    }
    const { quote, stock } = tokenIds(ctx);
    const o = poolOrder(quote.address, stock.address);
    const sqrtPriceX96 = startSqrtPriceX96(ctx.amounts.priceE8, o.stockIsCurrency0);
    const f = await fees(ctx);
    const data = encodeFunctionData({
      abi: positionManagerAbi,
      functionName: "multicall",
      args: [
        [
          encodeFunctionData({ abi: positionManagerAbi, functionName: "createAndInitializePoolIfNecessary", args: [o.token0, o.token1, LP_FEE, sqrtPriceX96] }),
          encodeFunctionData({ abi: positionManagerAbi, functionName: "refundETH" }),
        ],
      ],
    });
    await sendEvm(ctx, ctx.w.deployer, "pool", "create + initialise pool", { to: SAUCER.positionManager.address, data, value: f.poolCreate }, POOL_GAS_FLOOR);
    const p = await existingPool(ctx);
    if (!p) throw new Error("pool not found after creation");
    ctx.state.pool = p;
    record(ctx, "pool", "pool", p);
  },
};

const liquidity: Step = {
  name: "liquidity",
  title: "full-range liquidity: $500k mUSDT + $500k of the stock from the deployer (pays the mint fee, ~$0.05 in HBAR)",
  async status(ctx) {
    const p = ctx.state.pool;
    if (p) {
      const l = await ctx.pub.readContract({ address: p, abi: poolAbi, functionName: "liquidity" });
      if (l > 0n) return { done: true, detail: `pool liquidity ${l}` };
    }
    const f = await fees(ctx);
    return {
      done: false,
      detail: `mint ${ctx.amounts.poolQuote / 10n ** 6n} mUSDT + ${Number(ctx.amounts.poolStock) / 1e8} stock, ticks ${MIN_TICK}..${MAX_TICK}`,
      cost: weibarToTinybar(f.mint) + gasTinybars(ctx, MINT_GAS_FLOOR),
    };
  },
  async run(ctx) {
    const p = ctx.state.pool;
    if (!p) throw new Error(`no pool yet (run the "pool" step)`);
    if ((await ctx.pub.readContract({ address: p, abi: poolAbi, functionName: "liquidity" })) > 0n) return;
    const { quote, stock } = tokenIds(ctx);
    const o = poolOrder(quote.address, stock.address);
    const m = mintAmounts(ctx.amounts, o.stockIsCurrency0);
    const f = await fees(ctx);
    const deadline = BigInt(Math.floor(Date.now() / 1000) + 900);
    const data = encodeFunctionData({
      abi: positionManagerAbi,
      functionName: "multicall",
      args: [
        [
          encodeFunctionData({
            abi: positionManagerAbi,
            functionName: "mint",
            args: [
              {
                token0: o.token0,
                token1: o.token1,
                fee: LP_FEE,
                tickLower: MIN_TICK,
                tickUpper: MAX_TICK,
                amount0Desired: m.amount0,
                amount1Desired: m.amount1,
                amount0Min: (m.amount0 * 98n) / 100n,
                amount1Min: (m.amount1 * 98n) / 100n,
                recipient: ctx.w.deployer.account.address,
                deadline,
              },
            ],
          }),
          encodeFunctionData({ abi: positionManagerAbi, functionName: "refundETH" }),
        ],
      ],
    });
    await sendEvm(ctx, ctx.w.deployer, "liquidity", "mint full-range position", { to: SAUCER.positionManager.address, data, value: f.mint }, MINT_GAS_FLOOR, ["INVALID_NFT_ID"]);
  },
};

export function deploymentJson(ctx: Ctx) {
  const { quote, stock } = tokenIds(ctx);
  const s = ctx.state;
  if (!s.oracles.stock || !s.oracles.native || !s.companion || !s.pool || s.startBlock === undefined) {
    throw new Error("deployment incomplete: run every step before writing the deployment file");
  }
  const o = poolOrder(quote.address, stock.address);
  const t = s.ticker;
  return saucerChainDeploymentSchema.parse({
    schemaVersion: 3,
    venueType: "saucerswap-v2",
    chainId: CHAIN_ID,
    chainName: "Hedera Testnet",
    rpcAlias: "hedera_testnet",
    deployedAtBlock: s.startBlock,
    deployer: ctx.w.deployer.account.address,
    deployerAccountId: accountId(ctx, "deployer"),
    bot: ctx.w.bot.account.address,
    noiseTrader: ctx.w.noise.account.address,
    quoteToken: quote.address,
    quoteTokenId: quote.id,
    quoteSymbol: "mUSDT",
    quoteDecimals: QUOTE_DECIMALS,
    ethOracle: s.oracles.native,
    nativeSymbol: "HBAR",
    saucerswap: {
      factory: SAUCER.factory.address,
      swapRouter: SAUCER.swapRouter.address,
      quoterV2: SAUCER.quoterV2.address,
      positionManager: SAUCER.positionManager.address,
    },
    lpFee: LP_FEE,
    tickSpacing: TICK_SPACING,
    venueLimits: { paused: false, maxQuotePerSwap: ctx.amounts.maxQuotePerSwap.toString(), maxStockPerSwap: ctx.amounts.maxStockPerSwap.toString() },
    tickers: [t],
    stocks: {
      [t]: {
        ticker: t,
        stockToken: stock.address,
        stockTokenId: stock.id,
        stockSymbol: `m${t}`,
        stockDecimals: STOCK_DECIMALS,
        stockOracle: s.oracles.stock,
        uiCompanion: s.companion,
        pool: s.pool,
        currency0: o.token0,
        currency1: o.token1,
        stockIsCurrency0: o.stockIsCurrency0,
        addedAtBlock: s.startBlock,
      },
    },
  });
}

const write: Step = {
  name: "write",
  title: `deployment file contracts/deployments/${CHAIN_ID}.json (the bot and indexer pick Hedera up once it exists)`,
  async status(ctx) {
    if (!existsSync(DEPLOYMENT_FILE)) return { done: false, detail: "write after the other steps" };
    try {
      const want = JSON.stringify(deploymentJson(ctx));
      const have = JSON.stringify(loadDeployment(CHAIN_ID));
      return want === have ? { done: true, detail: "up to date" } : { done: false, detail: "differs from the state: rewrite" };
    } catch {
      return { done: false, detail: "rewrite" };
    }
  },
  async run(ctx) {
    const d = deploymentJson(ctx);
    writeFileSync(DEPLOYMENT_FILE, JSON.stringify(d, null, 2) + "\n");
    loadDeployment(CHAIN_ID); // re-validate through the same loader the bot uses
    record(ctx, "write", "deployment file", DEPLOYMENT_FILE);
  },
};

export const STEPS: Step[] = [accounts, tokens, associate, oracles, companion, distribute, allowances, pool, liquidity, write];

// ---------------------------------------------------------------------------------------------
// plan / run
// ---------------------------------------------------------------------------------------------

export async function planReport(ctx: Ctx, steps: Step[]): Promise<{ pending: Step[]; total: bigint }> {
  const pending: Step[] = [];
  let total = 0n;
  for (const [i, s] of steps.entries()) {
    let st: StepStatus;
    try {
      st = await s.status(ctx);
    } catch (err) {
      st = { done: false, detail: `cannot check yet: ${(err as Error).message.split("\n")[0]}` };
    }
    if (!st.done) {
      pending.push(s);
      total += st.cost ?? 0n;
    }
    ctx.log(`${String(i + 1).padStart(2)}. [${st.done ? "done" : "todo"}] ${s.name}: ${s.title}`);
    ctx.log(`      ${st.detail}${!st.done && st.cost ? `  (<= ${formatHbar(st.cost)})` : ""}`);
  }
  return { pending, total };
}

export async function runSteps(ctx: Ctx, steps: Step[]) {
  if (ctx.state.startBlock === undefined) {
    ctx.state.startBlock = Number(await ctx.pub.getBlockNumber());
    ctx.state.priceE8 = ctx.amounts.priceE8.toString();
    save(ctx);
  }
  for (const s of steps) {
    const st = await s.status(ctx);
    if (st.done) {
      ctx.log(`- ${s.name}: already done (${st.detail})`);
      continue;
    }
    ctx.log(`- ${s.name}: ${st.detail}`);
    await s.run(ctx);
    save(ctx);
  }
}

export const hbar = (tinybars: bigint) => Number(tinybars) / Number(TINYBAR_PER_HBAR);
export { WEIBAR_PER_TINYBAR };
