/**
 * Registers the EquityMesh agent fleet in ENS (ENSv2 on Sepolia). See docs/ENS.md.
 *
 *   npm run ens:plan             read-only: what exists, what each step would do
 *   npm run ens:setup -- --send  send the pending steps (deployer wallet, Sepolia)
 *
 *   equitymesh.eth                 the fleet (lists its agents in `equitymesh.agents`)
 *   ├── bot.equitymesh.eth         own resolver; the BOT's wallet may edit `equitymesh.status` there, nothing else
 *   ├── assistant.equitymesh.eth
 *   ├── noise.equitymesh.eth
 *   └── feed.equitymesh.eth
 *
 * Resumable: progress is kept in ens/state.json (git-ignored), every step is simulated before it is
 * sent, and finished steps are skipped. The result is written to ens/deployment.json (committed).
 * The deployer also signs the price feed's pushes on Sepolia: run this while the feed is stopped.
 */
import { parse as parseDotenv } from "dotenv";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  encodeFunctionData,
  http,
  keccak256,
  namehash,
  parseAbi,
  parseEventLogs,
  stringToHex,
  toHex,
  zeroAddress,
  zeroHash,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { normalize, packetToBytes } from "viem/ens";
import { loadDeployment } from "@equitymesh/core/deployments";
import { DEFAULT_FLEET_NAME, ENS_KEYS, ENSV2_SEPOLIA as E, type EnsDeployment } from "@equitymesh/core/ens";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "..");
const STATE_FILE = path.join(HERE, "state.json");
const OUT_FILE = path.join(HERE, "deployment.json");

const send = process.argv.includes("--send");
const FLEET = process.env.ENS_FLEET_NAME ?? DEFAULT_FLEET_NAME;
const LABEL = FLEET.replace(/\.eth$/, "");
const DASHBOARD = "https://app-equitymesh.projectdeadwood.my.id";
const API = "https://api-equitymesh.projectdeadwood.my.id";
const YEAR = 365n * 24n * 3600n;
/** every role and its admin counterpart (ENSv2 docs: the owner of a new proxy) */
const ALL_ROLES = BigInt("0x" + "1".repeat(64));

const registrarAbi = parseAbi([
  "function isAvailable(string label) view returns (bool)",
  "function getRegisterPrice(string label, uint64 duration, address paymentToken) view returns (uint256 base, uint256 premium)",
  "function makeCommitment(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, bytes32 referrer) pure returns (bytes32)",
  "function commit(bytes32 commitment)",
  "function register(string label, address owner, bytes32 secret, address subregistry, address resolver, uint64 duration, address paymentToken, bytes32 referrer) returns (uint256)",
]);
const factoryAbi = parseAbi([
  "function deployProxy(address implementation, uint256 salt, bytes data) returns (address)",
  "event ProxyDeployed(address indexed sender, address indexed proxyAddress, uint256 salt, address implementation)",
]);
const resolverAbi = parseAbi([
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants, bytes[] calls)",
  "function setAddress(bytes name, uint256 coinType, bytes addressBytes)",
  "function setText(bytes name, string key, string value)",
  "function multicall(bytes[] calls) returns (bytes[])",
  "function grantSetterRoles(bytes setter, address account) returns (bool)",
]);
const registryAbi = parseAbi([
  "struct Grant { address account; uint256 roleBitmap; }",
  "function initialize(Grant[] grants)",
  "function register(string label, address owner, address registry, address resolver, uint256 roleBitmap, uint64 expiry) returns (uint256)",
  "function getResolver(string label) view returns (address)",
]);
const erc20Abi = parseAbi(["function mint(address to, uint256 amount)", "function approve(address spender, uint256 value) returns (bool)", "function balanceOf(address) view returns (uint256)", "function allowance(address owner, address spender) view returns (uint256)"]);

type State = { secret?: Hex; committedAt?: number; fleetResolver?: Address; botResolver?: Address; registry?: Address; registered?: boolean; subnames?: string[]; records?: string[]; delegated?: boolean; txs: Record<string, Hex> };
const state: State = existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as State) : { txs: {} };
const save = () => writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");

// keys: only the deployer's, read without touching process.env; never printed
const env = parseDotenv(readFileSync(path.join(REPO, "contracts", ".env")));
const key = env.DEPLOYER_PRIVATE_KEY;
if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) throw new Error("DEPLOYER_PRIVATE_KEY missing in contracts/.env");
const deployer = privateKeyToAccount(key as Hex);
const rpc = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com";
const pub = createPublicClient({ chain: sepolia, transport: http(rpc, { timeout: 30_000, retryCount: 2 }) });
const wallet = createWalletClient({ account: deployer, chain: sepolia, transport: http(rpc, { timeout: 30_000 }) });

const d = loadDeployment(E.chainId);
if (d.deployer !== deployer.address) throw new Error(`DEPLOYER_PRIVATE_KEY controls ${deployer.address}, the Sepolia deployment was made by ${d.deployer}`);
const hedera = existsSync(path.join(REPO, "contracts", "deployments", "296.json")) ? loadDeployment(296) : null;
const chainsWithBot = [84532, 1301, 11155111, ...(hedera ? [296] : [])];

const dns = (name: string): Hex => toHex(packetToBytes(normalize(name)));
const log = (s: string) => console.log(s);

/** Sub-names (the agents). `own`: gets its own resolver so a delegated role covers this name only. */
const AGENTS: { label: string; wallet: Address | null; own: boolean; delegate: Address | null; text: Record<string, string> }[] = [
  {
    label: "bot",
    wallet: d.bot,
    own: true,
    delegate: d.bot,
    text: {
      [ENS_KEYS.description]: "EquityMesh arbitrage bot: buys a tokenized stock where it is cheap and sells it where it is rich, across chains.",
      [ENS_KEYS.class]: "Agent",
      [ENS_KEYS.role]: "arbitrage",
      [ENS_KEYS.chains]: chainsWithBot.join(","),
      [ENS_KEYS.url]: DASHBOARD,
      [ENS_KEYS.endpointWeb]: `${API}/api/status`,
      [ENS_KEYS.context]: [
        "# EquityMesh arbitrage bot",
        "Trades tokenized US stocks (NVDA, AAPL, ZM, MSFT, quoted in mUSDT) across Base Sepolia, Unichain Sepolia, Ethereum Sepolia and Hedera testnet.",
        "Every 15 s it reads each stock's pool on every chain, proposes one trade, and a fixed risk engine approves or rejects it.",
        `- Live state, read-only JSON: ${API}/api/status , ${API}/api/markets , ${API}/api/trades`,
        `- Its own status, written by the bot's wallet: the \`${ENS_KEYS.status}\` text record of this name`,
        `- Operator settings (minimum net profit, paused chains): ${API}/api/control`,
        "It takes no orders from other agents: it only trades price gaps it finds itself.",
      ].join("\n"),
    },
  },
  {
    label: "assistant",
    wallet: null,
    own: false,
    delegate: null,
    text: {
      [ENS_KEYS.description]: "EquityMesh chat assistant: answers questions about the bot from live data and, for operators, changes two settings after a confirmation.",
      [ENS_KEYS.class]: "Agent",
      [ENS_KEYS.role]: "assistant",
      [ENS_KEYS.url]: `${DASHBOARD}/assistant`,
      [ENS_KEYS.endpointWeb]: `${DASHBOARD}/assistant`,
      [ENS_KEYS.context]: [
        "# EquityMesh assistant",
        "Ask it how the arbitrage bot is doing (profit, trades, gaps, inventory, health). Guests can ask; signed-in operators can also raise the minimum net profit or pause / focus chains, each change confirmed first.",
        `- Chat: ${DASHBOARD}/assistant`,
        "It cannot trade, change risk limits, or see keys. It acts for bot." + FLEET + ".",
      ].join("\n"),
    },
  },
  {
    label: "noise",
    wallet: d.noiseTrader,
    own: false,
    delegate: null,
    text: {
      [ENS_KEYS.description]: "EquityMesh noise trader: pushes one pool 3.5-4.5% away from the reference price so the bot has a real gap to trade (testnet demo traffic).",
      [ENS_KEYS.class]: "Agent",
      [ENS_KEYS.role]: "noise",
      [ENS_KEYS.chains]: "84532,1301,11155111",
      [ENS_KEYS.url]: DASHBOARD,
      [ENS_KEYS.endpointWeb]: `${API}/api/swaps?trader=noise`,
      [ENS_KEYS.context]: "# EquityMesh noise trader\nNot a counterparty: it opens price gaps on purpose, one pool at a time, then waits until the bot closed them. Its swaps are labelled `noise` in " + API + "/api/swaps.",
    },
  },
  {
    label: "feed",
    wallet: d.deployer,
    own: false,
    delegate: null,
    text: {
      [ENS_KEYS.description]: "EquityMesh price feed: serves reference prices over HTTP and pushes them to the PriceOracle on each chain.",
      [ENS_KEYS.class]: "Agent",
      [ENS_KEYS.role]: "price-feed",
      [ENS_KEYS.chains]: "84532,1301,11155111",
      [ENS_KEYS.url]: `${API}/api/v1/prices/symbol/NASDAQ/NVDA`,
      [ENS_KEYS.endpointWeb]: `${API}/api/v1/prices/symbol/NASDAQ/NVDA`,
      [ENS_KEYS.context]: "# EquityMesh price feed\nReference price per stock: GET " + API + "/api/v1/prices/symbol/NASDAQ/<TICKER> (price has 8 decimals). Prices are simulated on the testnets.",
    },
  },
];
if (hedera && "deployerAccountId" in hedera) AGENTS[0]!.text[ENS_KEYS.hederaAccount] = "0.0.11757645";

async function tx(step: string, req: { address: Address; abi: readonly unknown[]; functionName: string; args: readonly unknown[] }): Promise<Hex> {
  // simulate first: nothing is sent if it would revert
  const { request } = await pub.simulateContract({ account: deployer, ...req } as never);
  const hash = await wallet.writeContract(request as never);
  const r = await pub.waitForTransactionReceipt({ hash, timeout: 240_000 });
  if (r.status !== "success") throw new Error(`${step}: reverted (${hash})`);
  state.txs[step] = hash;
  save();
  log(`    ${step}: ${hash}`);
  return hash;
}

async function deployProxy(step: string, implementation: Address, saltHash: Hex, data: Hex): Promise<Address> {
  const hash = await tx(step, { address: E.verifiableFactory, abi: factoryAbi, functionName: "deployProxy", args: [implementation, BigInt(saltHash), data] });
  const receipt = await pub.getTransactionReceipt({ hash });
  const ev = parseEventLogs({ abi: factoryAbi, eventName: "ProxyDeployed", logs: receipt.logs })[0];
  if (!ev) throw new Error(`${step}: no ProxyDeployed event`);
  return ev.args.proxyAddress;
}

const resolverInit = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: deployer.address, roleBitmap: ALL_ROLES }], []] });
const resolverSalt = (version: bigint) =>
  keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint256" }], [keccak256(stringToHex("OwnedResolver")), deployer.address, version]));

function recordCalls(name: string, walletAddr: Address | null, text: Record<string, string>): Hex[] {
  const n = dns(name);
  const calls: Hex[] = [];
  if (walletAddr) {
    // 60 = ETH; 0x80000000 = the default for every EVM chain (the same wallet trades on all of them)
    calls.push(encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [n, 60n, walletAddr] }));
    calls.push(encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [n, 0x80000000n, walletAddr] }));
  }
  for (const [k, v] of Object.entries(text)) calls.push(encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [n, k, v] }));
  return calls;
}

async function main() {
  log(`ENS fleet ${FLEET} on Sepolia (ENSv2) | owner ${deployer.address} | ${send ? "SENDING" : "plan only (--send to broadcast)"}`);
  const [available, price, eth] = await Promise.all([
    pub.readContract({ address: E.ethRegistrar, abi: registrarAbi, functionName: "isAvailable", args: [LABEL] }),
    pub.readContract({ address: E.ethRegistrar, abi: registrarAbi, functionName: "getRegisterPrice", args: [LABEL, YEAR, E.mockUsdc] }),
    pub.getBalance({ address: deployer.address }),
  ]);
  const cost = price[0] + price[1];
  log(`  ${FLEET}: ${state.registered ? "registered by this script" : available ? "available" : "NOT available"} | 1 year = ${Number(cost) / 1e6} MockUSDC | deployer ${Number(eth) / 1e18} ETH`);
  const steps = [
    ["resolvers", !!state.fleetResolver && !!state.botResolver, "deploy 2 resolvers (fleet, bot)"],
    ["registry", !!state.registry, "deploy the fleet's sub-registry"],
    ["register", !!state.registered, `mint + approve MockUSDC, commit, wait 60 s, register ${FLEET}`],
    ["subnames", (state.subnames?.length ?? 0) === AGENTS.length, `register ${AGENTS.map((a) => a.label).join(", ")} under ${FLEET}`],
    ["records", (state.records?.length ?? 0) === AGENTS.length + 1, "write address + text records"],
    ["delegate", !!state.delegated, `let the bot's wallet edit only \`${ENS_KEYS.status}\` on bot.${FLEET}`],
  ] as const;
  for (const [name, done, what] of steps) log(`  [${done ? "done" : "todo"}] ${name}: ${what}`);
  if (!send) return;
  if (!state.registered && !available) throw new Error(`${FLEET} is not available`);

  // 1. resolvers
  if (!state.fleetResolver) {
    state.fleetResolver = await deployProxy("resolver-fleet", E.permissionedResolverImpl, resolverSalt(0n), resolverInit);
    save();
  }
  if (!state.botResolver) {
    state.botResolver = await deployProxy("resolver-bot", E.permissionedResolverImpl, resolverSalt(1n), resolverInit);
    save();
  }
  log(`  resolvers: fleet ${state.fleetResolver}, bot ${state.botResolver}`);

  // 2. sub-registry (the agents are owned sub-names in it)
  if (!state.registry) {
    const salt = keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }], [keccak256(stringToHex("UserRegistry")), namehash(FLEET), 0n]));
    const init = encodeFunctionData({ abi: registryAbi, functionName: "initialize", args: [[{ account: deployer.address, roleBitmap: ALL_ROLES }]] });
    state.registry = await deployProxy("registry", E.userRegistryImpl, salt, init);
    save();
  }
  log(`  registry: ${state.registry}`);

  // 3. the fleet name
  if (!state.registered) {
    const balance = await pub.readContract({ address: E.mockUsdc, abi: erc20Abi, functionName: "balanceOf", args: [deployer.address] });
    if (balance < cost) await tx("usdc-mint", { address: E.mockUsdc, abi: erc20Abi, functionName: "mint", args: [deployer.address, cost * 2n] });
    const allowance = await pub.readContract({ address: E.mockUsdc, abi: erc20Abi, functionName: "allowance", args: [deployer.address, E.ethRegistrar] });
    if (allowance < cost) await tx("usdc-approve", { address: E.mockUsdc, abi: erc20Abi, functionName: "approve", args: [E.ethRegistrar, cost * 2n] });
    if (!state.secret) {
      state.secret = keccak256(toHex(`${Date.now()}-${Math.random()}-${deployer.address}`));
      save();
    }
    const args = [LABEL, deployer.address, state.secret, state.registry, state.fleetResolver, YEAR] as const;
    if (!state.committedAt) {
      const commitment = await pub.readContract({ address: E.ethRegistrar, abi: registrarAbi, functionName: "makeCommitment", args: [...args, zeroHash] });
      await tx("commit", { address: E.ethRegistrar, abi: registrarAbi, functionName: "commit", args: [commitment] });
      state.committedAt = Date.now();
      save();
    }
    const wait = state.committedAt + 75_000 - Date.now();
    if (wait > 0) {
      log(`  waiting ${Math.ceil(wait / 1000)} s for the commitment to mature...`);
      await new Promise((r) => setTimeout(r, wait));
    }
    await tx("register", { address: E.ethRegistrar, abi: registrarAbi, functionName: "register", args: [...args, E.mockUsdc, zeroHash] });
    state.registered = true;
    save();
  }

  // 4. sub-names
  state.subnames ??= [];
  const expiry = BigInt(Math.floor(Date.now() / 1000)) + YEAR - 3600n;
  for (const a of AGENTS) {
    if (state.subnames.includes(a.label)) continue;
    const resolver = a.own ? state.botResolver! : state.fleetResolver!;
    await tx(`subname-${a.label}`, { address: state.registry!, abi: registryAbi, functionName: "register", args: [a.label, deployer.address, zeroAddress, resolver, ALL_ROLES, expiry] });
    state.subnames.push(a.label);
    save();
  }

  // 5. records
  state.records ??= [];
  if (!state.records.includes("@")) {
    const fleetText = {
      [ENS_KEYS.description]: "EquityMesh: cross-chain arbitrage of tokenized US stocks. This name is the agent fleet; each agent is a sub-name.",
      [ENS_KEYS.url]: DASHBOARD,
      [ENS_KEYS.agents]: AGENTS.map((a) => a.label).join(","),
      [ENS_KEYS.context]: `# EquityMesh agent fleet\nAgents: ${AGENTS.map((a) => `${a.label}.${FLEET}`).join(", ")}. Each sub-name resolves to the agent's wallet and says what it does (\`agent-context\`) and where to reach it (\`agent-endpoint[web]\`). Dashboard: ${DASHBOARD}`,
    };
    await tx("records-fleet", { address: state.fleetResolver!, abi: resolverAbi, functionName: "multicall", args: [recordCalls(FLEET, deployer.address, fleetText)] });
    state.records.push("@");
    save();
  }
  for (const a of AGENTS) {
    if (state.records.includes(a.label)) continue;
    const resolver = a.own ? state.botResolver! : state.fleetResolver!;
    await tx(`records-${a.label}`, { address: resolver, abi: resolverAbi, functionName: "multicall", args: [recordCalls(`${a.label}.${FLEET}`, a.wallet, a.text)] });
    state.records.push(a.label);
    save();
  }

  // 6. Enhanced Access Control: the bot's wallet may set ONE text key on its own resolver
  if (!state.delegated) {
    const bot = AGENTS.find((a) => a.delegate)!;
    const setter = encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [dns(`${bot.label}.${FLEET}`), ENS_KEYS.status, ""] });
    await tx("delegate-status", { address: state.botResolver!, abi: resolverAbi, functionName: "grantSetterRoles", args: [setter, bot.delegate!] });
    state.delegated = true;
    save();
  }

  const out: EnsDeployment = {
    chainId: E.chainId,
    name: FLEET,
    owner: deployer.address,
    registry: state.registry!,
    resolver: state.fleetResolver!,
    agents: Object.fromEntries(
      AGENTS.map((a) => [
        a.label,
        { name: `${a.label}.${FLEET}`, resolver: a.own ? state.botResolver! : state.fleetResolver!, wallet: a.wallet, delegate: a.delegate, delegatedKey: a.delegate ? ENS_KEYS.status : null },
      ]),
    ),
    registeredAt: new Date().toISOString(),
    txs: state.txs,
  };
  writeFileSync(OUT_FILE, JSON.stringify(out, null, 2) + "\n");
  log(`\ndone: ${path.relative(REPO, OUT_FILE)} | ${E.explorer}`);
}

main().catch((err: Error) => {
  console.error(`error: ${err.message.split("\n").slice(0, 3).join(" | ")}`);
  process.exit(1);
});
