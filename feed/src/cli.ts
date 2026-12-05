import { DEPLOYMENTS_DIR, loadDeployment } from "@equitymesh/core/deployments";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { createPublicClient, createWalletClient, encodeDeployData, formatEther, http, parseAbi, type Abi, type Address, type Hex } from "viem";
import { adminSecrets, FEED_CHAINS, feedProcessEnv, loadFeedEnv, ORACLES_FILE, REPO_ROOT, rpcUrl, signers, type FeedChain, type FeedEnv } from "./config";
import { buildSeed, e8ToDecimal, readOracles, writeOracle, type SeedStock } from "./seed";

const USAGE = `EquityMesh price feed (hafidabid/mock-oracle-multichain, cloned at FEED_DIR)

  npm run feed:plan                          read-only: settings, wallets, balances, PriceOracle deploy estimate per chain
  npm run feed:deploy -- --chain 84532       deploy the PriceOracle on one chain (repeat --chain, or --all); records feed/oracles.json
  npm run feed:seed                          register our tickers, chains and token addresses in the feed's database
  npm run feed:set-updater                   read-only: is the FEED_UPDATER wallet an updater on every PriceOracle?
  npm run feed:set-updater -- --send         if not: the deployer (admin) grants it with setUpdater(wallet, true)
  npm run feed:start                         run the feed (HTTP API + dashboard on 127.0.0.1:3000, pushes prices on-chain)

seed options: --price NVDA=181.25 (repeatable; default: each stock's MockOracle on Base Sepolia)`;

const oracleAbi = parseAbi([
  "function latestRoundData() view returns (uint80, int256, uint256, uint256, uint80)",
]);

/** The team's PriceOracle: admin + updater roles. */
const priceOracleAbi = parseAbi([
  "function admin() view returns (address)",
  "function updaters(address) view returns (bool)",
  "function setUpdater(address account, bool enabled)",
]);

function artifact(env: FeedEnv): { abi: Abi; bytecode: Hex } {
  const file = path.join(env.FEED_DIR, "artifacts", "PriceOracle.json");
  if (!existsSync(file)) throw new Error(`missing ${file}: run \`npm install && npm run compile\` in ${env.FEED_DIR}`);
  return JSON.parse(readFileSync(file, "utf8")) as { abi: Abi; bytecode: Hex };
}

const clientFor = (env: FeedEnv, c: FeedChain) => createPublicClient({ transport: http(rpcUrl(env, c), { retryCount: 2, timeout: 60_000 }) });

function deployData(env: FeedEnv) {
  const s = signers(env);
  const a = artifact(env);
  return encodeDeployData({ abi: a.abi, bytecode: a.bytecode, args: [s.admin, s.updater.address, s.manager.address, BigInt(env.FEED_ORACLE_MAX_AGE_SEC)] });
}

async function plan(env: FeedEnv) {
  const s = signers(env);
  const oracles = readOracles();
  console.log(`feed repo     ${env.FEED_DIR}${existsSync(path.join(env.FEED_DIR, "backend")) ? "" : "  (NOT FOUND: clone hafidabid/mock-oracle-multichain there)"}`);
  console.log(`database      ${env.DATABASE_PATH}`);
  console.log(`push policy   heartbeat ${env.HEARTBEAT_MS / 1000}s, deviation ${env.DEVIATION_THRESHOLD_BPS} bps, poll ${env.POLLING_INTERVAL_MS / 1000}s (first start only; then the feed's Settings page)`);
  console.log(`contract age  maxPriceAge ${env.FEED_ORACLE_MAX_AGE_SEC}s   simulation on-chain: ${env.ALLOW_SIMULATION_ONCHAIN}`);
  console.log(`roles         admin + asset manager ${s.deployer.address} (deployer), updater ${s.updater.address} (${env.FEED_UPDATER})`);
  if (env.FEED_UPDATER !== "deployer") console.log(`              note: the ${env.FEED_UPDATER} wallet also trades; feed pushes and its swaps share a nonce`);
  const data = deployData(env);
  for (const c of FEED_CHAINS) {
    const pc = clientFor(env, c);
    const rec = oracles[String(c.chainId)];
    try {
      const [dep, upd] = await Promise.all([pc.getBalance({ address: s.deployer.address }), pc.getBalance({ address: s.updater.address })]);
      let deployLine = rec ? `PriceOracle ${rec.address} (from block ${rec.fromBlock})` : "";
      if (!rec) {
        const [gas, price] = await Promise.all([pc.estimateGas({ account: s.deployer.address, data }), pc.getGasPrice()]);
        deployLine = `deploy: ~${gas} gas, ~${formatEther(gas * price)} ETH`;
      }
      console.log(`${c.name.padEnd(17)} deployer ${formatEther(dep).slice(0, 8)} ETH, updater ${formatEther(upd).slice(0, 8)} ETH | ${deployLine}`);
    } catch (err) {
      console.log(`${c.name.padEnd(17)} RPC error: ${(err as Error).message.split("\n")[0]}`);
    }
  }
  const pending = FEED_CHAINS.filter((c) => !oracles[String(c.chainId)]);
  console.log(pending.length ? `\nnext: npm run feed:deploy -- ${pending.map((c) => `--chain ${c.chainId}`).join(" ")}` : "\nall PriceOracles deployed; next: npm run feed:seed, then npm run feed:start");
}

/**
 * Makes the FEED_UPDATER wallet an updater on every deployed PriceOracle (admin = deployer).
 * Read-only unless `send`. Idempotent: chains where it already is are skipped. Returns the chains
 * where the wallet still is NOT an updater.
 */
async function setUpdater(env: FeedEnv, send: boolean): Promise<string[]> {
  const s = signers(env);
  const oracles = readOracles();
  const missing: string[] = [];
  console.log(`updater wallet ${s.updater.address} (FEED_UPDATER=${env.FEED_UPDATER})${send ? "" : "  [read-only; --send to grant]"}`);
  for (const c of FEED_CHAINS) {
    const rec = oracles[String(c.chainId)];
    if (!rec) continue;
    const pc = clientFor(env, c);
    const oracle = rec.address as Address;
    const [admin, enabled] = await Promise.all([
      pc.readContract({ address: oracle, abi: priceOracleAbi, functionName: "admin" }),
      pc.readContract({ address: oracle, abi: priceOracleAbi, functionName: "updaters", args: [s.updater.address] }),
    ]);
    if (enabled) {
      console.log(`${c.name.padEnd(17)} ${oracle}: already an updater`);
      if (send && rec.updater !== s.updater.address) writeOracle(c.chainId, { ...rec, updater: s.updater.address });
      continue;
    }
    if (admin.toLowerCase() !== s.deployer.address.toLowerCase()) {
      throw new Error(`${c.name}: PriceOracle admin is ${admin}, not the deployer ${s.deployer.address}`);
    }
    if (!send) {
      console.log(`${c.name.padEnd(17)} ${oracle}: NOT an updater (deployer has ${formatEther(await pc.getBalance({ address: s.deployer.address })).slice(0, 8)} ETH)`);
      missing.push(c.name);
      continue;
    }
    const wallet = createWalletClient({ account: s.deployer, transport: http(rpcUrl(env, c)) });
    const hash = await wallet.writeContract({ address: oracle, abi: priceOracleAbi, functionName: "setUpdater", args: [s.updater.address, true], chain: null });
    console.log(`${c.name.padEnd(17)} setUpdater tx ${hash}`);
    const r = await pc.waitForTransactionReceipt({ hash, timeout: 600_000 });
    if (r.status !== "success") throw new Error(`${c.name}: setUpdater reverted (${hash})`);
    // load-balanced public RPCs (Unichain) can answer from a node a block behind: re-read a few times
    let now = false;
    for (let i = 0; i < 6 && !now; i++) {
      if (i > 0) await new Promise((res) => setTimeout(res, 3_000));
      now = await pc.readContract({ address: oracle, abi: priceOracleAbi, functionName: "updaters", args: [s.updater.address], blockNumber: r.blockNumber });
    }
    if (!now) throw new Error(`${c.name}: setUpdater mined but updaters(${s.updater.address}) still reads false (${hash})`);
    writeOracle(c.chainId, { ...rec, updater: s.updater.address });
    console.log(`${c.name.padEnd(17)} ${oracle}: updater granted (${c.explorer}/tx/${hash})`);
  }
  return missing;
}

async function deploy(env: FeedEnv, chainIds: number[]) {
  const s = signers(env);
  const data = deployData(env);
  for (const id of chainIds) {
    const c = FEED_CHAINS.find((x) => x.chainId === id);
    if (!c) throw new Error(`unknown chain ${id} (${FEED_CHAINS.map((x) => x.chainId).join(", ")})`);
    if (readOracles()[String(id)]) {
      console.log(`${c.name}: already deployed (${ORACLES_FILE}); skipped`);
      continue;
    }
    const pc = clientFor(env, c);
    if ((await pc.getChainId()) !== id) throw new Error(`${c.name}: RPC is not chain ${id}`);
    const fromBlock = Number(await pc.getBlockNumber());
    const gas = ((await pc.estimateGas({ account: s.deployer.address, data })) * 12n) / 10n;
    const wallet = createWalletClient({ account: s.deployer, transport: http(rpcUrl(env, c)) });
    const hash = await wallet.sendTransaction({ data, gas, chain: null });
    console.log(`${c.name}: deploy tx ${hash}`);
    const r = await pc.waitForTransactionReceipt({ hash, timeout: 600_000 });
    if (r.status !== "success" || !r.contractAddress) throw new Error(`${c.name}: deploy reverted (${hash})`);
    writeOracle(id, {
      address: r.contractAddress,
      fromBlock,
      admin: s.admin,
      updater: s.updater.address,
      manager: s.manager.address,
      maxPriceAge: env.FEED_ORACLE_MAX_AGE_SEC,
      deployTx: hash,
    });
    console.log(`${c.name}: PriceOracle ${r.contractAddress} (gas ${r.gasUsed}) -> ${path.relative(REPO_ROOT, ORACLES_FILE)}`);
  }
}

/** Our stocks and their token on each chain, from contracts/deployments. */
function stocksFromDeployments(): SeedStock[] {
  const byTicker = new Map<string, SeedStock>();
  for (const c of FEED_CHAINS) {
    if (!existsSync(path.join(DEPLOYMENTS_DIR, `${c.chainId}.json`))) continue;
    const d = loadDeployment(c.chainId);
    for (const t of d.tickers) {
      const s = byTicker.get(t) ?? { ticker: t, tokens: {} };
      s.tokens[c.chainId] = d.stocks[t]!.stockToken;
      byTicker.set(t, s);
    }
  }
  return [...byTicker.values()];
}

async function referencePrices(env: FeedEnv, tickers: string[], overrides: Record<string, bigint>): Promise<Record<string, bigint>> {
  const base = FEED_CHAINS[0];
  const d = loadDeployment(base.chainId);
  const pc = clientFor(env, base);
  const out: Record<string, bigint> = {};
  for (const t of tickers) {
    if (overrides[t]) {
      out[t] = overrides[t]!;
      continue;
    }
    const s = d.stocks[t];
    if (!s) throw new Error(`${t} has no MockOracle on ${base.name}: pass --price ${t}=<usd>`);
    const [, answer] = await pc.readContract({ address: s.stockOracle as Address, abi: oracleAbi, functionName: "latestRoundData" });
    out[t] = answer;
  }
  return out;
}

function parsePrices(list: string[]): Record<string, bigint> {
  const out: Record<string, bigint> = {};
  for (const p of list) {
    const m = /^([A-Z0-9]{1,8})=(\d+)(?:\.(\d{1,8}))?$/.exec(p.trim());
    if (!m) throw new Error(`--price ${p}: expected TICKER=USD, e.g. NVDA=181.25`);
    out[m[1]!] = BigInt(m[2]!) * 100_000_000n + BigInt((m[3] ?? "").padEnd(8, "0"));
  }
  return out;
}

function runFeed(env: FeedEnv, args: string[]): Promise<number> {
  if (!existsSync(path.join(env.FEED_DIR, "backend"))) throw new Error(`feed repo not found at ${env.FEED_DIR} (set FEED_DIR)`);
  mkdirSync(path.dirname(env.DATABASE_PATH), { recursive: true });
  const admin = adminSecrets(env);
  const child = spawn(process.execPath, args, { cwd: env.FEED_DIR, stdio: "inherit", env: { ...process.env, ...feedProcessEnv(env, admin) } });
  for (const sig of ["SIGINT", "SIGTERM"] as const) process.on(sig, () => child.kill(sig));
  return new Promise((resolve) => child.on("exit", (code) => resolve(code ?? 1)));
}

async function seed(env: FeedEnv, priceArgs: string[]) {
  const stocks = stocksFromDeployments();
  const prices = await referencePrices(env, stocks.map((s) => s.ticker), parsePrices(priceArgs));
  const oracles = readOracles();
  const seedJson = buildSeed(stocks, prices, oracles);
  const file = path.join(REPO_ROOT, "data", "feed-seed.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(seedJson, null, 2) + "\n");
  console.log(`seed: ${seedJson.assets.map((a) => `${a.symbol} ${a.price}`).join(", ")}; chains ${seedJson.chains.map((c) => c.chainId).join(", ") || "none yet"}; ${seedJson.deployments.length} token bindings`);
  if (!seedJson.chains.length) console.log("note: no PriceOracle deployed yet; prices are served over HTTP only until chains are added (re-run seed after feed:deploy)");
  const code = await runFeed(env, ["backend/src/seed.js", file]);
  if (code !== 0) throw new Error(`feed seed exited with ${code}`);
  console.log(`starting prices: ${Object.entries(prices).map(([t, p]) => `${t} ${e8ToDecimal(p)}`).join(", ")}`);
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      chain: { type: "string", multiple: true },
      all: { type: "boolean", default: false },
      price: { type: "string", multiple: true },
      send: { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  const cmd = positionals[0];
  if (values.help || !cmd) return console.log(USAGE);
  const env = loadFeedEnv();
  switch (cmd) {
    case "plan":
      return plan(env);
    case "deploy": {
      const ids = values.all ? FEED_CHAINS.map((c) => c.chainId) : (values.chain ?? []).map(Number);
      if (!ids.length) throw new Error("say which chains: --chain <id> (repeatable) or --all");
      return deploy(env, ids);
    }
    case "seed":
      return seed(env, values.price ?? []);
    case "set-updater":
      await setUpdater(env, values.send);
      return;
    case "start": {
      // a wallet without the updater role makes every push revert: say so loudly, in the background (never delays the start)
      void setUpdater(env, false).then(
        (missing) => missing.length && console.log(`WARNING: feed pushes will revert on ${missing.join(", ")}: run npm run feed:set-updater -- --send`),
        (err: Error) => console.log(`updater check skipped: ${err.message.split("\n")[0]}`),
      );
      const admin = adminSecrets(env);
      console.log(`feed: http://${env.HOST}:${env.PORT}  (login ${admin.username}; password${admin.file ? ` in ${admin.file}` : " from the environment"})`);
      process.exitCode = await runFeed(env, ["backend/src/server.js"]);
      return;
    }
    default:
      throw new Error(`unknown command "${cmd}"\n\n${USAGE}`);
  }
}

main().catch((err: Error) => {
  console.error(`error: ${err.message}`);
  process.exit(1);
});
