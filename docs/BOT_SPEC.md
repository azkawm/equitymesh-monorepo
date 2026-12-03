# EquityMesh: Bot Spec (cycle log, execution policy, strategy interface)

This is the contract between the **TypeScript bot**, the **dashboard**, and the **AI strategy**.
If all three follow this file, they can be built in parallel and the AI can be compared with the baseline on equal terms.

| Section | Audience |
|---|---|
| [1. Cycle lifecycle](#1-cycle-lifecycle) | everyone |
| [2. Cycle log: `logs/cycles.jsonl`](#2-cycle-log-logscyclesjsonl) | bot (writes), dashboard + evaluation (read) |
| [3. Execution and failed-leg policy](#3-execution-and-failed-leg-policy) | bot executor |
| [4. Strategy interface (baseline + AI)](#4-strategy-interface-baseline--ai) | bot strategy slot, AI |
| [5. Reason codes](#5-reason-codes) | everyone |
| [6. Config defaults](#6-config-defaults) | bot |

Decisions already made (see `ARCHITECTURE.md` for context):

- Three venues: Base Sepolia (84532), Unichain Sepolia (1301) and Ethereum Sepolia (11155111); addresses, token symbols and decimals from `contracts/deployments/<chainId>.json`. Each cycle trades the cheapest against the richest active venue.
- Assets: stock **mMTLA** (18 decimals) quoted in **mIDR** (2 decimals, like IDRX). Code and log fields use neutral names (`quote*`, `stock*`); the symbols come from the deployment files.
- Inventory model: the bot holds mIDR + mMTLA on every chain; **no bridge in the trade loop**.
- **Both legs are sent at the same time**, each with its own on-chain min-out + deadline via `EquityMeshRouter`.
- AI job = **context-aware go / wait** (option A). Anomaly detection (option B) is a presentation talking point only, not built.

---

## 1. Cycle lifecycle

```mermaid
stateDiagram-v2
    [*] --> Monitor: scheduler tick (never overlaps the previous cycle)
    Monitor --> Done_RPC: no venue readable
    Monitor --> Done_Halted: breaker open (monitor + log only)
    Monitor --> Done_PriceError: price API unavailable (PRICE_SOURCE_ERROR)
    Monitor --> Strategy: snapshot OK
    Strategy --> Done_NoAction: NO_ACTION / WAIT
    Strategy --> Risk: ARBITRAGE proposal
    Risk --> Done_Rejected: any check fails
    Risk --> FreshnessGate: approved
    FreshnessGate --> Done_Stale: approval too old
    FreshnessGate --> Done_Skipped: tx still in flight on a chain
    FreshnessGate --> Simulate: fresh
    Simulate --> Done_Failed: either leg would revert (nothing sent)
    Simulate --> Done_Simulated: DRY_RUN
    Simulate --> Execute: LIVE
    Execute --> Done_Executed: both legs confirmed
    Execute --> Retry: exactly one leg failed
    Execute --> Done_Failed: both legs failed
    Execute --> Done_Halted: receipt timeout
    Retry --> Done_Executed: retry confirmed
    Retry --> Done_Partial: retry failed or not allowed
    Done_RPC --> [*]
    Done_PriceError --> [*]
    Done_NoAction --> [*]
    Done_Rejected --> [*]
    Done_Stale --> [*]
    Done_Skipped --> [*]
    Done_Simulated --> [*]
    Done_Executed --> [*]
    Done_Failed --> [*]
    Done_Partial --> [*]: breaker opens
    Done_Halted --> [*]: operator must --resume
```

**Every tick writes exactly one record** to `logs/cycles.jsonl`, including `NO_ACTION`, `REJECTED` and error cycles. "Nothing happened, and why" is data too: it feeds the rejection-reason chart and the AI evaluation.

| `outcome` | Meaning | Sent anything? |
|---|---|---|
| `NO_ACTION` / `WAIT` | Strategy found nothing to do (or the AI chose to wait) | no |
| `REJECTED` | Risk engine said no (first failing check in `reasonCode`) | no |
| `STALE` | Approval older than `APPROVAL_MAX_AGE_SEC` when the executor got it | no |
| `SKIPPED` | A previous transaction on one of the traded chains is still unresolved | no |
| `SIMULATED` | DRY_RUN: approved and both legs simulated OK from the bot's address | no |
| `EXECUTED` | Both legs confirmed (possibly after one retry) | yes |
| `PARTIAL` | One leg confirmed, the other failed and the retry was skipped or failed | yes |
| `FAILED` | Both legs reverted, a leg failed its pre-send simulation, or an error (RPC / strategy / risk / executor) | maybe |
| `HALTED` | Breaker open, or a receipt timed out | maybe |

---

## 2. Cycle log: `logs/cycles.jsonl`

### 2.1 Format rules

| Rule | Detail |
|---|---|
| File | `bot/logs/cycles.jsonl`, append-only, one JSON object per line, UTF-8 |
| When | Written once at the end of every cycle; if the process crashes mid-cycle, the next start writes a record with `outcome: "FAILED"` and `reasonCode: "BOT_RESTARTED_MID_CYCLE"` |
| Versioning | Every record has `schemaVersion: 2` (since the mIDR switch, 2026-12-03; version 1 = mUSD era, §2.5). Additive changes keep the version; renames or removals bump it |
| Reference price | `market.oracle` and `venues[].oracle` carry `source`: `"torontox"` (TorontoX API, 5-minute SMA; `updatedAt` = API calculation time) or `"onchain"` (MockOracle). `ethPriceE8` is always the chain's ETH oracle |
| Assets | Every record names its tokens: `assets: { quoteSymbol: "mIDR", quoteDecimals: 2, stockSymbol: "mMTLA", stockDecimals: 18 }`. Readers format amounts with these decimals |
| **Token amounts** | **Strings of raw integer units** (no floats): quote (mIDR) = 2 decimals, stock (mMTLA) = 18 decimals, ETH = 18 decimals (wei). Signed values allowed: `"-138464"` |
| Quote amounts | Fields like `quoteIn`, `gross`, `net`, `gasBuy` are quote-token raw units as strings. `"136182225"` = 1,361,822.25 mIDR |
| Prices | `*E8` = quote tokens per 1 stock token with 8 decimals, as string. `"70000000000"` = 700.00 mIDR |
| Ratios | `*Bps` = integer basis points (100 bps = 1%) |
| Time | `*At` = ISO-8601 UTC; durations in ms (`*Ms`) |
| Missing data | `null`, never omitted. Readers can rely on every key existing |

Raw-unit strings avoid JavaScript float precision loss and let the dashboard format with the token's decimals.

### 2.2 Record shape

```ts
type CycleRecord = {
  schemaVersion: 2;
  cycleId: string;                // ULID or UUID
  assets: { quoteSymbol: string; quoteDecimals: number; stockSymbol: string; stockDecimals: number };
  startedAt: string;
  finishedAt: string;
  mode: "DRY_RUN" | "LIVE";       // DRY_RUN = everything except sending transactions
  strategy: {
    id: string;                   // "baseline-v1" | "ai-context-v1"
    role: "PRIMARY" | "SHADOW";   // PRIMARY drives execution; SHADOW is logged only
  };
  outcome: "NO_ACTION" | "WAIT" | "REJECTED" | "STALE" | "SKIPPED" | "SIMULATED" | "EXECUTED" | "PARTIAL" | "FAILED" | "HALTED";
  reasonCode: string;             // see section 5
  timings: { monitorMs: number; strategyMs: number; riskMs: number | null; executionMs: number | null };

  market: MarketSnapshot | null;  // null only in a BOT_RESTARTED_MID_CYCLE record
  proposal: Proposal | null;      // null only when the cycle failed before the strategy ran
  risk: RiskVerdict | null;       // null when no ARBITRAGE proposal reached the risk engine
  costs: { estimated: Costs | null; actual: Costs | null }; // actual: only when both legs confirmed
  execution: Execution | null;    // null when the executor did not run; SIMULATED has legs with status NOT_SENT
  inventory: { before: Inventory[]; after: Inventory[] | null };
  shadow: ShadowComparison | null;// filled when a SHADOW strategy ran in the same tick
  breaker: { open: boolean; reason: string | null };
  errors: { stage: "MONITOR" | "STRATEGY" | "RISK" | "EXECUTION" | "LOG"; message: string }[];
};

type MarketSnapshot = {
  oracle: OracleReading;          // reference: the API price (PRICE_SOURCE=torontox) or REFERENCE_CHAIN_ID's MockOracle
  venues: {
    chainId: number;
    name: string;
    blockNumber: number;
    poolId: string;
    midPriceE8: string;           // from StateView.getSlot0, raw-unit price
    deviationBps: number;         // pool vs oracle
    liquidity: string;
    hook: { paused: boolean; maxQuotePerSwap: string; maxStockPerSwap: string };
    stock: { uiMultiplier: string; pendingUiMultiplier: string | null; pendingEffectiveAt: string | null }; // ERC-8056
    gas: {
      gasPriceWei: string;
      l1FeeWeiPerSwap: string | null; // OP-stack L1 data fee estimate; "0" on Ethereum Sepolia; null if the estimate failed
      swapGasUnits: string;           // per-swap gas the risk engine assumes on this chain (160k L2s, 300k Sepolia)
    };
    oracle: OracleReading;        // stock reference (API or this chain's MockOracle) + this chain's ETH price
  }[];
  gapBps: number | null;          // (richest - cheapest) / cheapest among ACTIVE venues
};

type OracleReading = {
  stockPriceE8: string;           // stock reference price
  ethPriceE8: string;             // always the chain's ETH / quote oracle (gas costing)
  updatedAt: string;              // API calculation time, or the oracle's updatedAt
  ageSec: number;
  source: "torontox" | "onchain"; // additive in v2
};

type Proposal = {
  action: "ARBITRAGE" | "NO_ACTION" | "WAIT";
  buyChainId: number | null;
  sellChainId: number | null;
  quoteIn: string | null;         // strategy's size; the risk engine re-quotes it independently
  expectedStockOut: string | null;
  expectedQuoteOut: string | null;
  expectedGross: string | null;
  waitUntil: string | null;       // AI only: when to reconsider (WAIT)
  rationale: string | null;       // AI: free text; baseline: short fixed string
  confidence: number | null;      // AI only, 0..1; informational, never used by the risk engine
  contextUsed: string[];          // e.g. ["PENDING_SPLIT:1301", "ORACLE_AGE_HIGH"]
};

type RiskVerdict = {
  approved: boolean;
  reasonCode: string;             // "APPROVED" or the first failing check's code
  checks: { code: string; name: string; pass: boolean; value: string | null; limit: string | null; detail: string }[];
};

type Costs = {                    // all amounts except stockOut / gasUnits* in quote-token raw units
  quoteIn: string; stockOut: string; quoteOut: string;
  midEdge: string; lpFeeBuy: string; lpFeeSell: string; priceImpact: string;
  gross: string;
  gasUnitsBuy: string; gasUnitsSell: string;
  gasBuy: string; gasSell: string; // execution gas + OP-stack L1 data fee, valued at the ETH / quote oracle
  rebalanceReserve: string;
  net: string;
};

type Execution = {
  legs: {
    side: "BUY" | "SELL";
    chainId: number;
    attempt: number;              // 1 = first send, 2 = retry
    status: "CONFIRMED" | "REVERTED" | "NOT_SENT" | "TIMEOUT";
    txHash: string | null;
    amountIn: string;
    minAmountOut: string;
    amountOut: string | null;
    deadline: string;
    gasUsed: string | null;
    effectiveGasPriceWei: string | null;
    l1FeeWei: string | null;
    blockNumber: number | null;
    revertReason: string | null;  // e.g. "InsufficientOutput", "SwapsPaused", "DeadlineExpired"
    quotedAmountOut: string;      // additive: fresh V4Quoter output right before signing
    simulatedAmountOut: string | null; // additive: router simulation from the bot's address
    hookEvents: number;           // additive: EquityMeshSwap events with the bot's executorTag (1 per confirmed leg)
  }[];
  gapAfterBps: number | null;     // buy vs sell venue after the trade (post-trade snapshot)
};

type Inventory = { chainId: number; quote: string; stock: string; eth: string };

type ShadowComparison = {        // planned with the AI strategy; always null today
  primary: { strategyId: string; action: string; buyChainId: number | null; quoteIn: string | null; reasonCode: string };
  shadow:  { strategyId: string; action: string; buyChainId: number | null; quoteIn: string | null; reasonCode: string; rationale: string | null };
  agree: boolean;                 // same action AND same direction
  shadowRiskApproved: boolean | null; // would the risk engine have approved the shadow proposal?
  shadowEstimatedNet: string | null;
};
```

### 2.3 Example: the first live testnet trade (abridged, schemaVersion 1)

Real record from 2026-11-30, on the previous mUSD deployment, so it uses the **version 1 field names** (`*Usd`,
`usd`; see §2.5 for the mapping to version 2). Base Sepolia shocked to $102, Unichain Sepolia at $100. Buy on
Unichain, sell on Base.

```json
{
  "schemaVersion": 1,
  "cycleId": "7397952c-44c7-409f-b4f9-083a78ec5e4a",
  "startedAt": "2026-11-30T20:05:05.586Z",
  "finishedAt": "2026-11-30T20:05:14.682Z",
  "mode": "LIVE",
  "strategy": { "id": "baseline-v1", "role": "PRIMARY" },
  "outcome": "EXECUTED",
  "reasonCode": "APPROVED",
  "timings": { "monitorMs": 3358, "strategyMs": 557, "riskMs": 443, "executionMs": 2952 },
  "market": {
    "oracle": { "stockUsdE8": "10000000000", "ethUsdE8": "300000000000", "updatedAt": "2026-11-30T19:11:22.000Z", "ageSec": 3225 },
    "venues": [
      { "chainId": 84532, "name": "Base Sepolia", "midPriceE8": "10200000000", "deviationBps": 200,
        "hook": { "paused": false, "maxUsdPerSwap": "25000000000", "maxStockPerSwap": "250000000000000000000" },
        "stock": { "uiMultiplier": "1000000000000000000", "pendingUiMultiplier": null, "pendingEffectiveAt": null },
        "gas": { "gasPriceWei": "6000000", "l1FeeWeiPerSwap": "152" } },
      { "chainId": 1301, "name": "Unichain Sepolia", "midPriceE8": "10000000598", "deviationBps": 0 }
    ],
    "gapBps": 199
  },
  "proposal": { "action": "ARBITRAGE", "buyChainId": 1301, "sellChainId": 84532, "usdIn": "3458201985",
                "expectedStockOut": "34359805054469655455", "expectedUsdOut": "3482138652", "expectedGrossUsd": "23936667",
                "waitUntil": null, "rationale": "buy cheapest, sell richest; size maximises quoted gross", "confidence": null, "contextUsed": [] },
  "risk": { "approved": true, "reasonCode": "APPROVED", "checks": [
    { "code": "ORACLE_STALE", "name": "Oracle freshness", "pass": true, "value": "3225", "limit": "3600", "detail": "max age 3225s (limit 3600s)" }
  ] },
  "costs": {
    "estimated": { "grossUsd": "23936667", "gasUnitsBuy": "220000", "gasUnitsSell": "220000", "gasBuyUsd": "990", "gasSellUsd": "3960", "rebalanceReserveUsd": "3458201", "netUsd": "20473516" },
    "actual":    { "grossUsd": "23936667", "gasUnitsBuy": "134561", "gasUnitsSell": "134910", "gasBuyUsd": "605",  "gasSellUsd": "2428", "rebalanceReserveUsd": "3458201", "netUsd": "20475433" }
  },
  "execution": { "legs": [
    { "side": "BUY",  "chainId": 1301,  "attempt": 1, "status": "CONFIRMED", "txHash": "0x6332d99824128fc780d36e0737b96dfbde377bd200b88be6c064ae50d4f95039",
      "amountIn": "3458201985", "minAmountOut": "34188006029197307177", "amountOut": "34359805054469655455", "gasUsed": "134561", "hookEvents": 1 },
    { "side": "SELL", "chainId": 84532, "attempt": 1, "status": "CONFIRMED", "txHash": "0xf242ca90b19d465c9c0511f952062b354b99254dd82f511894c78ba46110b981",
      "amountIn": "34359805054469655455", "minAmountOut": "3464727958", "amountOut": "3482138652", "gasUsed": "134910", "hookEvents": 1 }
  ], "gapAfterBps": 60 },
  "inventory": {
    "before": [ { "chainId": 84532, "usd": "99999940090", "stock": "1000000000000000000000", "eth": "19997483201260770" },
                { "chainId": 1301,  "usd": "99999940090", "stock": "1000000000000000000000", "eth": "19999656073014660" } ],
    "after":  [ { "chainId": 84532, "usd": "103482078742", "stock": "965640194945530344545", "eth": "19996673741260609" },
                { "chainId": 1301,  "usd": "96541738105",  "stock": "1034359805054469655455", "eth": "19999454231514434" } ]
  },
  "shadow": null,
  "breaker": { "open": false, "reason": null },
  "errors": []
}
```
(Abridged: real records contain every key from §2.2, all 8 risk checks and every cost field; `null` where not applicable. Estimated gas was still the old 220k per leg; the bot now uses 160k on the L2s and 300k on Ethereum Sepolia, §6.)

### 2.4 What the dashboard derives from it

| Metric (from the project brief) | Derived from |
|---|---|
| Opportunities detected | count of records with `proposal.action == "ARBITRAGE"` |
| Approvals / rejections by reason | `risk.approved`, `reasonCode` |
| Estimated vs realized net | `costs.estimated.net` vs `costs.actual.net` (format with `assets.quoteDecimals`) |
| Execution success rate | `outcome` in `EXECUTED` vs `PARTIAL` / `FAILED` (LIVE records only; `SIMULATED` = dry-run approvals) |
| Detection-to-decision time | `timings.monitorMs + strategyMs + riskMs` |
| Gap before vs after | `market.gapBps` vs `execution.gapAfterBps` |
| AI vs baseline | `shadow.agree`, `shadow.shadowEstimatedNet`, disagreement list with `rationale` |

On-chain cross-check: every confirmed leg also emits `SwapExecuted` (router, authenticated trader) and `EquityMeshSwap` (hook, includes `executorTag`).

### 2.5 Version 1 → 2 (mUSD → mIDR, 2026-12-03)

Version 1 records (mUSD era, 6-decimal quote, before 2026-12-03) and version 2 records must not be summed together:
their quote amounts are in different tokens and decimals. Readers should check `schemaVersion` and, in v2, `assets`.

| Version 1 | Version 2 |
|---|---|
| — | `assets` (new, top level) |
| `market.oracle.stockUsdE8` / `ethUsdE8` (also per venue) | `stockPriceE8` / `ethPriceE8` |
| `venues[].hook.maxUsdPerSwap` | `maxQuotePerSwap` |
| — | `venues[].gas.swapGasUnits` (additive) |
| `proposal.usdIn` / `expectedUsdOut` / `expectedGrossUsd` | `quoteIn` / `expectedQuoteOut` / `expectedGross` |
| `costs.*.usdIn` / `usdOut` | `quoteIn` / `quoteOut` |
| `costs.*.midEdgeUsd`, `lpFeeBuyUsd`, `lpFeeSellUsd`, `priceImpactUsd`, `grossUsd`, `gasBuyUsd`, `gasSellUsd`, `rebalanceReserveUsd`, `netUsd` | same names without `Usd` (`midEdge`, ..., `net`) |
| `inventory.*[].usd` | `quote` |

The circuit-breaker state file changed the same way (`bot/state/breaker.json` version 2); the bot refuses a version 1 file instead of mixing mUSD and mIDR losses.

---

## 3. Execution and failed-leg policy

### 3.1 Before sending (freshness gate)

| Rule | Default | If violated |
|---|---|---|
| Approval age (risk verdict to send) | ≤ 15 s | `STALE` / `APPROVAL_STALE`: log it, nothing sent; the next tick re-evaluates |
| Quote age per leg | re-quote immediately before signing | — |
| `minAmountOut` | fresh quote − 50 bps | enforced on-chain by the router |
| `deadline` | now + 120 s | enforced on-chain by the router |
| Balances | input token on each chain ≥ leg size, ETH ≥ 3× the leg's estimated gas fee | `REJECTED` / `INSUFFICIENT_INVENTORY` |
| In-flight transactions | at most **one** per chain per wallet | `SKIPPED` / `TX_IN_FLIGHT`: nothing sent |
| **Pre-send simulation** | both legs simulated (`eth_call` of the router from the bot's address, with the real min-out and deadline) | `FAILED` / `LEG_SIMULATION_FAILED`: **nothing sent**, decoded revert in `revertReason` |

DRY_RUN stops after the simulation (`SIMULATED`), so a dry run proves the exact transactions would succeed at that block.
The two legs are on different chains, so they use different nonces and can be sent at the same time safely.

### 3.2 Outcome matrix

| Buy leg | Sell leg | `outcome` | Exposure after | Bot action |
|---|---|---|---|---|
| ✅ confirmed | ✅ confirmed | `EXECUTED` | Balanced (stock moved between chains) | Normal |
| ✅ confirmed | ❌ reverted | `PARTIAL` | **Long** mMTLA on buy chain | One retry of the sell leg (§3.3), else halt |
| ❌ reverted | ✅ confirmed | `PARTIAL` | **Short** mMTLA vs target on sell chain | One retry of the buy leg (§3.3), else halt |
| ❌ reverted | ❌ reverted | `FAILED` | Unchanged (only gas spent) | Continue; counts toward the consecutive-failure breaker |
| ⏳ timeout | any | `HALTED` / `LEG_TIMEOUT_UNRESOLVED` | Unknown | **Never resend blindly.** The receipt is awaited for up to 90 s. If still unknown: the chain stays marked in-flight (later ticks are `SKIPPED`), the breaker opens and stores the tx hash. The operator checks the hash on the explorer, then restarts with `--resume`. |

"Reverted" includes the router's own guards (`InsufficientOutput`, `DeadlineExpired`) and the hook's (`SwapsPaused`, `SwapExceedsLimit`). Record the decoded name in `revertReason`.

### 3.3 Single retry rule

Only for `PARTIAL`, only once, only for the failed leg:

1. Re-quote the failed leg now.
2. Recompute **realized** net = (confirmed leg actual) + (retry quote) − all gas so far − rebalance reserve.
3. Retry only if realized net ≥ `−MAX_RETRY_LOSS` (default −80,000 mIDR) **and** the venue is not paused **and** the size is within hook limits.
4. Send with a fresh min-out and deadline. Log it as a second entry in `execution.legs` with `attempt: 2`.
5. If the retry is skipped or fails: `outcome: "PARTIAL"`, `reasonCode: "LEG_FAILED"`, **open the circuit breaker**.

**No automatic unwind.** Reversing the confirmed leg pays the LP fee and price impact again, and on a demo testnet a human decision is safer and easier to explain. Inventory on every chain means a single-leg fill is an exposure, not a loss of funds. A leg on Ethereum Sepolia (12 s blocks) confirms later than one on an L2 (~2 s), so one-sided windows are longer on routes through Sepolia.

### 3.4 Circuit breaker

```mermaid
flowchart LR
    T1["Unresolved PARTIAL"] --> OPEN
    T2["3 consecutive execution failures"] --> OPEN
    T3["Realized loss over 24h above MAX_DAILY_LOSS"] --> OPEN
    T4["Inventory on any chain below MIN_INVENTORY after a trade"] --> OPEN
    T5["Receipt timed out (tx hash kept)"] --> OPEN
    OPEN["Breaker OPEN<br/>monitor + log only,<br/>no new trades"] -->|"operator: --resume"| CLOSED["Breaker CLOSED"]
```

| `breaker.reason` | Trigger |
|---|---|
| `UNRESOLVED_PARTIAL` | A cycle ended `PARTIAL` (one-sided fill, retry skipped or failed) |
| `LEG_TIMEOUT_UNRESOLVED` | A receipt timed out; the hash is kept in `state/breaker.json` (`pendingTx`) and printed on `--resume` |
| `CONSECUTIVE_FAILURES` | `MAX_CONSECUTIVE_FAILED` cycles in a row ended `BOTH_LEGS_FAILED`, `LEG_SIMULATION_FAILED` or `EXECUTION_ERROR`; any `EXECUTED` resets the count |
| `DAILY_LOSS_LIMIT` | Sum of realized `net` over the last 24 h below `−MAX_DAILY_LOSS` |
| `LOW_INVENTORY` | After a trade, mIDR or mMTLA on any chain below `MIN_INVENTORY_QUOTE` / `MIN_INVENTORY_STOCK` |

While open, the bot keeps monitoring and writing records with `outcome: "HALTED"`, `reasonCode: "CIRCUIT_BREAKER_OPEN"` and `breaker.open: true`, so the dashboard shows it is alive but not trading. The state is persisted in `bot/state/breaker.json`, so a restart does not close it. **Resume is manual only:** `npm start -- --resume`.

RPC errors, `PRICE_SOURCE_ERROR`, `STALE`, `SKIPPED`, `REJECTED` and strategy/risk errors do **not** count toward the breaker. The tick is logged and the next tick tries again.

---

## 4. Strategy interface (baseline + AI)

Both strategies implement the same function, so either can be `PRIMARY` and the other `SHADOW`.

```ts
interface Strategy {
  id: string;                                              // "baseline-v1" | "ai-context-v1"
  propose(input: StrategyInput): Promise<Proposal>;        // Proposal from section 2.2
}

type StrategyInput = {
  market: MarketSnapshot;                                  // section 2.2
  inventory: Inventory[];
  policy: Readonly<Policy>;                                // read-only (minNetProfit, maxNotional, maxSlippageBps, ... §6)
  context: StrategyContext;                                // used by the AI; the baseline ignores it
  quote: (chainId: number, quoteToStock: boolean, amountIn: bigint) => Promise<bigint>; // live V4Quoter
};

type StrategyContext = {
  pendingCorporateActions: { chainId: number; currentUiMultiplier: string; pendingUiMultiplier: string; effectiveAt: string }[];
  oracleAgeSec: number;
  marketSession: "OPEN" | "CLOSED" | "UNKNOWN";            // demo: set from config; no real feed yet
  recentCycles: Pick<CycleRecord, "startedAt" | "outcome" | "reasonCode" | "market">[]; // last N (default 10)
};
```

### 4.1 Baseline (`baseline-v1`): already proven in fork tests

Cheapest active venue → richest active venue, ternary search on quoted gross, `ARBITRAGE` if gross > 0 else `NO_ACTION`. It ignores `context`. Reference implementation: `contracts/test/fork/ForkArbBase.sol` (`_strategy`, `_optimalSize`); bot implementation: `bot/src/strategy/baseline.ts` (size searched with a local copy of the v4 swap math, then confirmed with 2 live Quoter calls; the local model matched the Quoter to the unit on testnet).

In the bot, inventory is part of each venue in `market` (`venues[].bot`), so `StrategyInput` has no separate `inventory` field.

### 4.2 AI (`ai-context-v1`): option A, context-aware go / wait

**Job:** decide whether a price gap is **safe to treat as a mispricing right now**, using context the arithmetic ignores. It may return `ARBITRAGE` (optionally smaller than the baseline size), `NO_ACTION`, or `WAIT` with a `waitUntil` time and a rationale.

| Context signal | Where it comes from | Expected AI behaviour |
|---|---|---|
| Pending ERC-8056 multiplier change (stock split) on one chain | `MockStock8056.newUIMultiplier()` / `effectiveAt()` per chain | `WAIT` until after `effectiveAt`: the two tokens' entitlements are in transition, so equivalence is uncertain |
| Oracle old (but still inside the 1 h hard limit) | `oracle.ageSec` | Reduce size or `WAIT` |
| Underlying market closed | `context.marketSession` | Reduce size: off-hours gaps may be price discovery, not mispricing |
| Gap reappearing right after a recent trade | `recentCycles` | Reduce size or `WAIT`: possible one-sided flow |

**Hard boundaries (unchanged by AI):**

- The AI never holds keys and never calls the router. It returns a `Proposal` JSON only.
- The output is **schema-validated**. Invalid JSON, unknown chain IDs, or non-integer amounts → `NO_ACTION` with `reasonCode: "AI_INVALID_OUTPUT"`. It never falls back to executing the baseline's trade silently.
- The risk engine **re-quotes and recomputes everything**. `confidence`, `rationale` and the AI's `expectedGross` are logged, never trusted.
- The AI's `quoteIn` is capped by the same policy and hook limits as the baseline.

**Rollout:**

1. **Shadow:** the baseline is `PRIMARY`, the AI is `SHADOW`. Both run on the same snapshot each tick; `shadow` in the cycle log records agreement and the AI's would-be net.
2. **Demo:** schedule a split on one chain (`MockStock8056.setUIMultiplier(2e18, now + 10 min)` from the deployer), shock a pool, and show the disagreement: **the baseline trades and the AI waits, with its reason**.
3. Optionally promote the AI to `PRIMARY` with the baseline in `SHADOW`.

**Honesty note for the pitch:** a hand-written rule ("don't trade within X minutes of a pending multiplier change") could reproduce any single behaviour above. The AI's claim is that it weighs several soft signals together and explains each decision, and that every decision is measured against the baseline on the same data. Do not claim it is more profitable unless the logs show it.

---

## 5. Reason codes

| Code | Outcome | Set by |
|---|---|---|
| `APPROVED` | `EXECUTED` / `SIMULATED` | risk engine (kept by the executor when it succeeds) |
| `NO_GROSS_EDGE` | `NO_ACTION` | strategy / risk |
| `INSUFFICIENT_ACTIVE_VENUES` | `NO_ACTION` | strategy |
| `AI_WAIT` | `WAIT` | AI strategy |
| `AI_INVALID_OUTPUT` | `NO_ACTION` | strategy wrapper |
| `ORACLE_STALE` | `REJECTED` | risk engine |
| `POOL_ORACLE_DEVIATION` | `REJECTED` | risk engine |
| `SIZE_ABOVE_MAX` | `REJECTED` | risk engine |
| `INSUFFICIENT_INVENTORY` | `REJECTED` | risk engine / freshness gate |
| `VENUE_PAUSED` | `REJECTED` | risk engine |
| `HOOK_LIMIT_EXCEEDED` | `REJECTED` | risk engine |
| `NET_PROFIT_BELOW_MINIMUM` | `REJECTED` | risk engine |
| `APPROVAL_STALE` | `STALE` | freshness gate |
| `TX_IN_FLIGHT` | `SKIPPED` | freshness gate |
| `LEG_SIMULATION_FAILED` | `FAILED` | executor (nothing sent) |
| `LEG_FAILED` | `PARTIAL` | executor |
| `BOTH_LEGS_FAILED` | `FAILED` | executor |
| `LEG_TIMEOUT_UNRESOLVED` | `HALTED` | executor |
| `CIRCUIT_BREAKER_OPEN` | `HALTED` | scheduler |
| `RPC_ERROR` | `FAILED` | monitor (no venue readable) |
| `PRICE_SOURCE_ERROR` | `FAILED` | monitor (TorontoX API unreachable or invalid; nothing traded, breaker unaffected) |
| `STRATEGY_ERROR` | `FAILED` | cycle (strategy threw, e.g. a quote RPC call failed) |
| `RISK_ERROR` | `FAILED` | cycle (risk engine threw) |
| `EXECUTION_ERROR` | `FAILED` | cycle (executor threw unexpectedly) |
| `BOT_RESTARTED_MID_CYCLE` | `FAILED` | startup |

The risk-engine codes from `ORACLE_STALE` to `NET_PROFIT_BELOW_MINIMUM` (plus `NO_GROSS_EDGE` and `INSUFFICIENT_ACTIVE_VENUES`) match `contracts/test/fork/ForkArbBase.sol`, so fork logs and live logs are comparable. Error details go to `errors[]` with the stage. Breaker reasons are listed in §3.4.

---

## 6. Config defaults

Same values as the fork tests unless noted. All of them are policy, so the strategy (baseline or AI) can read but never change them.

| Key | Default | Note |
|---|---|---|
| `DRY_RUN` | `true` | Must be explicitly set to `false` to send transactions |
| `CYCLE_INTERVAL_SEC` | `15` | |
| `REFERENCE_CHAIN_ID` | `84532` | With `PRICE_SOURCE=onchain`: whose oracle fills the top-level `market.oracle` (each venue also logs its own) |
| `PRICE_SOURCE` | `torontox` | Stock reference price: TorontoX API (`torontox`) or each chain's MockOracle (`onchain`) |
| `PRICE_API_URL` / `PRICE_API_ASSET` / `PRICE_API_QUOTE` | `https://oracle-1.torontox.id/api/v1/oracle/MTLA` / `MTLA` / `IDR` | The response must name this asset and currency |
| `MAX_API_PRICE_AGE_SEC` | `600` | Freshness limit with `PRICE_SOURCE=torontox` (the API updates every minute) |
| `MARKET_SESSION` | `UNKNOWN` | `OPEN` / `CLOSED` / `UNKNOWN`, passed to the strategy context |
| `PRIMARY_STRATEGY` / `SHADOW_STRATEGY` | `baseline-v1` / `none` | **Planned** with the AI strategy; today the bot always runs `baseline-v1` as PRIMARY |
| `MIN_NET_PROFIT` | `15000` | Whole quote tokens (IDR), like every amount key below |
| `MAX_NOTIONAL` | `450000000` | Kept below the hook's 500M mIDR per-swap cap, so `SIZE_ABOVE_MAX` fires first |
| `MAX_ORACLE_AGE_SEC` | `3600` | Freshness limit with `PRICE_SOURCE=onchain` |
| `MAX_POOL_ORACLE_DEVIATION_BPS` | `1000` | |
| `MAX_SLIPPAGE_BPS` | `50` | min-out vs fresh quote |
| `REBALANCE_RESERVE_BPS` | `10` | Stand-in for future bridging cost |
| `DEADLINE_SEC` | `120` | |
| `APPROVAL_MAX_AGE_SEC` | `15` | Freshness gate |
| `MAX_RETRY_LOSS` | `80000` | New (bot only) |
| `MAX_DAILY_LOSS` | `400000` | New (bot only) |
| `MAX_CONSECUTIVE_FAILED` | `3` | New (bot only) |
| `MIN_INVENTORY_QUOTE` / `MIN_INVENTORY_STOCK` | `100000000` / `150000` | New (bot only), per chain |
| Gas | **live** `gasPrice` + OP-stack L1 data fee (L2s only) | Replaces the fork tests' fixed 0.02 gwei |
| Gas units per swap (estimate) | `160,000` on the L2s, `300,000` on Ethereum Sepolia | `swapGas` per chain in `bot/src/config/chains.ts`. Measured ~135k-152k on the L2s, ~272k on Sepolia (Amsterdam gas pricing); fork tests keep 220k. Actual costs always use the receipt's `gasUsed` |

The mUSD-era keys (`MIN_NET_PROFIT_USD`, `MAX_NOTIONAL_USD`, `MAX_RETRY_LOSS_USD`, `MAX_DAILY_LOSS_USD`,
`MIN_INVENTORY_USD`) are rejected at startup with a message naming the new key, so an old override is never
silently dropped.
| Receipt timeout | `90 s` | Then `LEG_TIMEOUT_UNRESOLVED` (§3.2) |

Sending real transactions needs **both** `DRY_RUN=false` and the `--live` CLI flag.
