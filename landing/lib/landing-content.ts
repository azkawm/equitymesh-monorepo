// All public copy, links and capability status for the landing page live here.
// Anything presented as fact must trace to the repo (see the source comments).
// Case: headings, buttons and labels use Title Case (small words lowercase unless
// first: a, an, the, and, or, for, to, of, on, in, at, by, as); body copy stays
// in sentence case.

import { resolveApiUrl, resolveAppUrl } from "./app-url";

const REPO = "https://github.com/azkawm/equitymesh-monorepo";

export const links = {
  github: REPO,
  architecture: `${REPO}/blob/main/docs/ARCHITECTURE.md`,
  firstTrade: `${REPO}/blob/main/docs/ARCHITECTURE.md#35-first-live-trade-2026-11-30`,
  botSpec: `${REPO}/blob/main/docs/BOT_SPEC.md`,
  failedLegPolicy: `${REPO}/blob/main/docs/BOT_SPEC.md#3-execution-and-failed-leg-policy`,
  botReadme: `${REPO}/blob/main/bot/README.md`,
  contracts: `${REPO}/tree/main/contracts`,
  // the operator dashboard, from NEXT_PUBLIC_APP_URL at build time; null renders "Coming soon"
  app: resolveAppUrl(),
  // the public read-only API (docs/API.md), from NEXT_PUBLIC_API_URL; the live panel reads it
  api: resolveApiUrl(),
  apiDocs: `${REPO}/blob/main/docs/API.md`,
};

export const meta = {
  title: "EquityMesh: Autonomous Market Infrastructure",
  description: "Agent-powered infrastructure for monitoring and coordinating tokenized equity markets across chains.",
};

export const nav = [
  { label: "Protocol", href: "#system" },
  { label: "Agent Demo", href: "#demo" },
  { label: "Controls", href: "#control" },
  { label: "Developers", href: "#developers" },
];

export const hero = {
  eyebrow: "// AGENTIC MARKET INFRASTRUCTURE",
  titleA: "Fragmented Markets.",
  titleB: "Autonomous Coordination.",
  body: "EquityMesh connects tokenized equity markets across chains, enabling autonomous agents to discover opportunities, evaluate risk, and execute eligible strategies.",
  primaryCta: "Explore Agent Demo",
  appCta: "Launch App",
  docsCta: "Read the Architecture",
  repoCta: "View the Code on GitHub",
  microcopy: "TESTNET PROTOTYPE / SIMULATED MARKET SCENARIO",
};

// Each capability links to the section that shows it working.
export const capabilities = [
  { label: "CROSS-CHAIN DISCOVERY", detail: "One asset, read on every supported chain", href: "#system" },
  { label: "RISK-CONSTRAINED EXECUTION", detail: "Deterministic checks gate every trade", href: "#control" },
  { label: "VERIFIABLE ACTIVITY", detail: "A real testnet trade, linked on-chain", href: "#evidence" },
];

export const problem = {
  eyebrow: "01 / MARKET FRAGMENTATION",
  title: "One Asset. Multiple Disconnected Markets.",
  body: "As tokenized equities expand across chains, prices, liquidity, and market data can become fragmented. Managing each venue independently adds operational complexity.",
  caption:
    "Illustrative spot prices, not executable quotes. A displayed gap is not yet an opportunity: depth, fees, gas and timing decide whether any of it can be captured.",
};

export type ProtocolStep = {
  id: string;
  label: string;
  copy: string; // sentence under the step tab
  heading: string; // Title Case heading in the detail panel
  visual: string;
  record: { k: string; v: string }[];
  note: string;
};

export const system = {
  eyebrow: "02 / THE SYSTEM",
  title: "From Asset Registration to Coordinated Execution.",
  steps: [
    {
      id: "register",
      label: "Register",
      copy: "Establish asset identity and supported deployments.",
      heading: "Establish Asset Identity and Supported Deployments.",
      visual: "Registry Record",
      // Source: contracts/deployments/<chainId>.json
      record: [
        { k: "assets", v: "mAAPL · mMSFT · mNVDA · mZM (mock US stocks)" },
        { k: "quote", v: "mUSDT, 6 decimals" },
        { k: "deployments", v: "84532 · 1301 · 11155111" },
        { k: "venue", v: "Uniswap v4 pool + EquityMesh hook, per stock" },
      ],
      note: "Today the registry is the set of deployment files the bot reads. An issuer-facing registry is planned.",
    },
    {
      id: "observe",
      label: "Observe",
      copy: "Read prices, liquidity and executable quotes across chains.",
      heading: "Read Prices, Liquidity and Executable Quotes Across Chains.",
      visual: "Pool Telemetry",
      record: [
        { k: "venues", v: "Base Sepolia · Unichain Sepolia · Sepolia" },
        { k: "reads", v: "mid price, depth, hook limits, pause flag" },
        { k: "reference", v: "price API, one USD price per ticker" },
        { k: "cadence", v: "one cycle every 15 s" },
      ],
      note: "Quotes come from the pools themselves, so the agent sees what a trade would actually fill at.",
    },
    {
      id: "evaluate",
      label: "Evaluate",
      copy: "Simulate trade size and validate risk constraints.",
      heading: "Simulate Trade Size and Validate Risk Constraints.",
      visual: "Policy Checks",
      record: [
        { k: "proposal", v: "ARBITRAGE · WAIT · NO_ACTION" },
        { k: "checks", v: "8 deterministic risk checks" },
        { k: "result", v: "APPROVED or the first failing code" },
        { k: "strategy", v: "baseline-v1 (AI slot planned)" },
      ],
      note: "The strategy proposes. The risk engine decides, and the strategy can read the policy but never change it.",
    },
    {
      id: "execute",
      label: "Execute",
      copy: "Submit eligible trades using pre-positioned inventory.",
      heading: "Submit Eligible Trades Using Pre-Positioned Inventory.",
      visual: "Two Independent Trade Legs",
      record: [
        { k: "leg A", v: "buy on the cheaper venue" },
        { k: "leg B", v: "sell on the richer venue" },
        { k: "guards", v: "min-out + deadline per leg, on-chain" },
        { k: "bridge", v: "none in the trade loop" },
      ],
      note: "Both legs go out at once from inventory already on each chain. They are two transactions, not one atomic swap.",
    },
    {
      id: "verify",
      label: "Verify",
      copy: "Reconcile outcomes and record transaction evidence.",
      heading: "Reconcile Outcomes and Record Transaction Evidence.",
      visual: "Audit Trace",
      record: [
        { k: "log", v: "bot/logs/cycles.jsonl" },
        { k: "compares", v: "estimated vs actual, per leg" },
        { k: "events", v: "EquityMeshSwap, tagged by the bot" },
        { k: "on failure", v: "circuit breaker opens" },
      ],
      note: "Every cycle writes one line, including the cycles that decided to do nothing.",
    },
  ] satisfies ProtocolStep[],
};

export const demo = {
  eyebrow: "03 / AGENT IN ACTION",
  title: "See the Agent Make a Decision.",
  body: "Follow an illustrative market discrepancy from discovery to execution, or see why an unsafe trade is rejected.",
  idle: "Idle. Pick a scenario and press Run Scenario. Nothing happens until you do.",
  sequenceLabel: "What a Run Does",
  sequence: [
    "discover the asset on both venues",
    "read quotes and the reference price",
    "check inventory on each chain",
    "simulate the trade",
    "run the policy gate",
    "submit both legs",
    "confirm each leg",
    "write the report",
  ],
  disclaimer:
    "Runs locally in your browser. No wallet, no network calls, no transactions. Pool sizes and prices are illustrative, quoted in USD like the mUSDT pools.",
};

// Source: the bot's own record of the trade, served by the public API (links.api +
// /api/cycles/<cycleId>): outcome EXECUTED, both legs CONFIRMED. The dry run of the same
// opportunity (cycle 410cb7dd…) ran 26 s earlier.
const TRADE_CYCLE = "7de7b0d7-9956-400b-b85c-d4ae57ca9f4f";

export const firstTrade = {
  date: "2026-12-04",
  title: "The Same Loop, Run on Public Testnets.",
  body: "On the current mUSDT pools, the bot ran this exact cycle against live pools: a dry run first, then both legs for real, 26 seconds apart.",
  facts: [
    { k: "Route", v: "NVDA: buy Unichain Sepolia, sell Base Sepolia" },
    { k: "Size", v: "1,729.08 mUSDT" },
    { k: "Net", v: "+10.23 mUSDT (estimate +10.23)" },
    { k: "Gap", v: "2.00% → 1.29%" },
  ],
  txs: [
    {
      leg: "Buy Leg",
      chain: "Unichain Sepolia",
      hash: "0x93a399bd797240bab31529f5cf08318f5fc16696b9e03f08104db93c6df413e8",
      url: "https://sepolia.uniscan.xyz/tx/0x93a399bd797240bab31529f5cf08318f5fc16696b9e03f08104db93c6df413e8",
    },
    {
      leg: "Sell Leg",
      chain: "Base Sepolia",
      hash: "0x9b3ac2650ac2b3f7c4712eb9a62554eb8f5bfbe7e3e07feaf6fbb213e3f31c04",
      url: "https://sepolia.basescan.org/tx/0x9b3ac2650ac2b3f7c4712eb9a62554eb8f5bfbe7e3e07feaf6fbb213e3f31c04",
    },
  ],
  logCta: "Full Cycle Record (JSON)",
  logUrl: `${links.api}/api/cycles/${TRADE_CYCLE}`,
  // Source: docs/ARCHITECTURE.md §3.5 (previous deployment, quoted in mUSD).
  earlier: { label: "First Run, 2026-11-30 (mUSD)", href: links.firstTrade },
};

// The live panel under the trade: read in the browser from the public API, never filled in.
export const live = {
  title: "Live From the Bot",
  unavailable: "Live data is unavailable right now. The trade above is still verifiable on-chain.",
  simulated: "Reference prices currently come from the demo price simulator, not live market data.",
  // "see more" goes to the dashboard once it has a URL (links.app), else to the API docs
  more: links.app ? { label: "Open Dashboard", href: links.app } : { label: "API Docs", href: links.apiDocs },
};

export const control = {
  eyebrow: "04 / BUILT FOR CONTROL",
  title: "Autonomy Within Defined Limits.",
  body: "Agents propose actions. Deterministic checks validate them. Execution remains bounded by configured policies and wallet permissions.",
  nonAtomicTitle: "Two Legs, Two Chains, No Atomic Guarantee.",
  nonAtomic: [
    "A cross-chain trade is two separate transactions. One can confirm while the other fails.",
    "When that happens the runtime re-quotes the failed leg and retries once, only if the venue is live and the realized loss stays inside the limit.",
    "If the retry is skipped or fails, the circuit breaker opens and new execution stops. There is no automatic unwind: a person decides.",
  ],
  limits:
    "EquityMesh policy binds the EquityMesh runtime and the hooked pools. It does not bind other traders on public DEXs, and arbitrage narrows a gap without adding LP capital.",
  policyCta: "Read the Failed-Leg Policy",
};

export const participation = {
  eyebrow: "05 / TWO SIDES OF THE MESH",
  title: "One Infrastructure. Two Ways to Participate.",
  issuer: {
    label: "For Issuers and Tokenization Platforms",
    items: [
      "Register assets.",
      "Monitor market quality.",
      "Define supported strategies and policies.",
      "Inspect execution evidence.",
    ],
    cta: "Explore Issuer Portal",
  },
  operator: {
    label: "For Agent Operators and Market Makers",
    items: [
      "Discover eligible assets.",
      "Connect your own inventory.",
      "Evaluate opportunities.",
      "Execute within supported constraints.",
    ],
    cta: "Explore Agent Console",
    botCta: "Bot Setup on GitHub",
    note: "Today an operator runs the bot from the public repository against the testnet deployments. A permissionless operator network is not live.",
  },
};

export type ModuleStatus = "live" | "partial" | "planned";

export const developers = {
  eyebrow: "06 / OPEN INFRASTRUCTURE",
  title: "Designed for Composable Market Operations.",
  body: "Each stage is a separate module with a narrow job. The status column reflects the repository today, not the roadmap.",
  modules: [
    { name: "Issuer Console", status: "planned", where: "not started" },
    { name: "Registry & Eligibility", status: "partial", where: "contracts/deployments/*.json" },
    { name: "Market Intelligence", status: "live", where: "bot/src/monitor, price API reference" },
    { name: "Agent Runtime", status: "partial", where: "baseline-v1 live, AI strategy planned" },
    { name: "Risk Validation", status: "live", where: "bot/src/risk, 8 checks" },
    { name: "Execution Adapters", status: "live", where: "EquityMeshRouter + hook, 3 testnets" },
    { name: "Audit Evidence", status: "live", where: "cycles.jsonl, dashboard planned" },
  ] satisfies { name: string; status: ModuleStatus; where: string }[],
  readPath: "Read-only discovery for third-party agents (planned): registry → market intelligence, no execution rights.",
  codeLabel: "Illustrative interface. No SDK package is published yet.",
  code: `const assets = await mesh.discoverAssets({ eligible: true });
const snapshot = await mesh.getMarketSnapshot(assets[0].id);
const proposal = await mesh.simulateStrategy(snapshot);
const decision = await mesh.validateExecution(proposal);
// Execution requires an authorized operator wallet.`,
  cta: "Read the Architecture",
};

export const finalCta = {
  title: "Build for Markets That Never Stand Still.",
  body: "Explore a new infrastructure layer for coordinated tokenized equity markets.",
};

export const footer = {
  descriptor: "Agent-powered market quality infrastructure for tokenized equities.",
  disclaimer:
    "EquityMesh is a hackathon prototype. Demonstration data and simulated executions do not represent live market performance. Not an offer to trade securities.",
};
