# EquityMesh: Bot Spec (cycle log, execution policy, strategy interface)

This file specifies the TypeScript arbitrage bot in `bot/` and the cycle record it writes. It is the
contract between the bot and its readers: the SQLite database (`packages/db`), the read-only API
([API.md](API.md)) and the dashboard. When this file and the code disagree, the code wins; fix this file.

| Section | Audience |
|---|---|
| [1. Cycle lifecycle](#1-cycle-lifecycle) | everyone |
| [2. Cycle log](#2-cycle-log) | bot (writes), database, API, dashboard (read) |
| [3. Execution and failed-leg policy](#3-execution-and-failed-leg-policy) | bot executor, operator |
| [4. Strategy interface](#4-strategy-interface) | bot strategy slot |
| [5. Reason codes](#5-reason-codes) | everyone |
| [6. Config and commands](#6-config-and-commands) | bot, operator |
| [7. Reference price and market hours](#7-reference-price-and-market-hours) | bot, feed |

Design in one table:

| Topic | Decision |
|---|---|
| Venues | Base Sepolia (84532), Unichain Sepolia (1301), Ethereum Sepolia (11155111): Uniswap v4 pools behind `EquityMeshHook`, swaps through `EquityMeshRouter`. Hedera testnet (296, SaucerSwap V2) is supported in code and joins automatically once `contracts/deployments/296.json` exists; it is not deployed. |
| Addresses | Loaded from `contracts/deployments/<chainId>.json` through `packages/core` (`deployments.ts`). Nothing is hard-coded. |
| Assets | Stocks **NVDA, AAPL, ZM, MSFT** (tokens `mNVDA`, `mAAPL`, `mZM`, `mMSFT`, 18 decimals) quoted in **mUSDT** (6 decimals). One pool per stock per chain. The deployment files are checked at startup: every venue must use the same quote token with 6 decimals, and every EVM stock must have 18 decimals. |
| Multi-stock | Each cycle reads every stock on every chain, evaluates every stock, and executes **at most one** trade: the approved one with the best estimated net. |
| Route | Per stock: buy on the cheapest active venue, sell on the richest. "Active" = read successfully and hook not paused. |
| Inventory | The bot holds mUSDT, every stock and gas ETH on every chain. **No bridge in the trade loop.** |
| Legs | Both legs are simulated first, then sent at the same time, each with its own on-chain min-out and deadline. |
| Reference price | The team price feed over HTTP (§7.1). The on-chain MockOracles are used only for the ETH price, or for the stock price with `PRICE_SOURCE=onchain`. |
| Production | Docker Compose service `bot` runs with `DRY_RUN=true` and without `--live`, so it never sends a transaction (§6.3). |

---

## 1. Cycle lifecycle

```mermaid
stateDiagram-v2
    [*] --> Monitor: scheduler tick (never overlaps the previous cycle)
    Monitor --> Done_RPC: no venue readable for any stock
    Monitor --> Done_Halted: breaker open (monitor + log only)
    Monitor --> MarketHours: snapshot OK
    MarketHours --> Done_Closed: MARKET_HOURS=enforce and US market closed
    MarketHours --> PerStock: open, or MARKET_HOURS=off
    PerStock --> Choose: strategy + risk engine for every stock, in parallel
    Choose --> Done_NoAction: nothing approved, nothing rejected
    Choose --> Done_Rejected: nothing approved, at least one stock rejected
    Choose --> Done_AllFailed: every stock failed (e.g. PRICE_SOURCE_ERROR)
    Choose --> FreshnessGate: best approved stock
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
    Retry --> Done_Partial: retry skipped or failed
    Done_RPC --> [*]
    Done_Closed --> [*]
    Done_NoAction --> [*]
    Done_Rejected --> [*]
    Done_AllFailed --> [*]
    Done_Stale --> [*]
    Done_Skipped --> [*]
    Done_Simulated --> [*]
    Done_Executed --> [*]
    Done_Failed --> [*]
    Done_Partial --> [*]: breaker opens
    Done_Halted --> [*]: operator must --resume
```

Step by step (`bot/src/cycle.ts`):

1. **Monitor.** All stocks in parallel. Per stock, every venue is read in parallel, and the price API is
   called once for that ticker. An EVM venue is one multicall at one block: pool `slot0` and liquidity
   (StateView), stock and ETH MockOracles, hook pause flag and per-pool swap limits, ERC-8056 UI
   multiplier state, bot balances; plus the live gas price and, on OP-stack chains, the L1 data fee of
   a typical router swap. A venue that fails to read is left out of the snapshot and reported in
   `errors[]`; the cycle goes on with the others.
2. **Breaker.** If the circuit breaker is open, the cycle stops here (`HALTED` / `CIRCUIT_BREAKER_OPEN`).
3. **Market hours.** The US session is computed for every cycle (§7.2). With `MARKET_HOURS=enforce`
   and the market closed, the cycle stops (`NO_ACTION` / `MARKET_CLOSED`).
4. **Strategy + risk, per stock.** A stock whose price API call failed gets `PRICE_SOURCE_ERROR` and
   trades nothing. A stock whose gap is below the control setting's minimum gap gets `BELOW_MIN_GAP`
   (§6.4) and is not evaluated further. Otherwise the strategy proposes, and an `ARBITRAGE` proposal goes to the risk engine.
5. **Choose.** The approved stock with the best estimated net is executed. With no approval, the record
   refers to the rejected stock with the largest quoted gross (the near miss), else a `WAIT`, else none.
6. **Execute** (§3), then, if any transaction was sent, re-read the traded stock's venues for
   `inventory.after` and `execution.gapAfterBps`.

**Every tick writes exactly one record**, including `NO_ACTION`, `REJECTED` and error cycles.

| `outcome` | Meaning | Sent anything? |
|---|---|---|
| `NO_ACTION` | No stock had a trade worth proposing, or the market is closed (`MARKET_CLOSED`) | no |
| `WAIT` | A strategy chose to wait (the baseline never does) | no |
| `REJECTED` | No stock approved; the risk engine rejected at least one (first failing check of the chosen stock in `reasonCode`) | no |
| `STALE` | Approval older than `APPROVAL_MAX_AGE_SEC` when the executor got it | no |
| `SKIPPED` | A previous transaction on one of the two chains is still unresolved | no |
| `SIMULATED` | DRY_RUN: approved and both legs simulated OK from the bot's address | no |
| `EXECUTED` | Both legs confirmed (possibly after one retry) | yes |
| `PARTIAL` | One leg confirmed; the retry of the other was skipped or failed | yes |
| `FAILED` | No venue readable, every stock failed, a leg failed its simulation, both legs reverted, or an executor error | maybe |
| `HALTED` | Breaker open, or a receipt timed out | maybe |

---

## 2. Cycle log

### 2.1 Format rules

Where records go:

| Sink | Detail |
|---|---|
| `bot/logs/cycles.jsonl` | Append-only, one JSON object per line, UTF-8. **Source of truth.** |
| SQLite (`packages/db`) | Every record is also written to the shared database (`data/equitymesh.db` unless `DATABASE_URL` is set), together with a per-stock market view for the dashboard. On startup the bot imports any `cycles.jsonl` records the database is missing. A database error only prints a warning; it never stops or delays trading. Only `schemaVersion: 3` lines are imported. |
| API | Served read-only by the dashboard app: `GET /api/cycles` (summaries), `GET /api/cycles/:cycleId` (the full record), `GET /api/events` (one event per finished cycle). See [API.md](API.md). |

If the process dies mid-cycle, the next start writes a record for the interrupted cycle with
`outcome: "FAILED"`, `reasonCode: "BOT_RESTARTED_MID_CYCLE"`, `market: null` and an `EXECUTION` error
asking the operator to check every chain for bot transactions. (The bot writes
`bot/state/cycle-in-progress.json` at the start of each tick and removes it at the end.)

Field conventions:

| Rule | Detail |
|---|---|
| Version | Every record has `schemaVersion: 3`. Additive changes keep the version; renames or removals bump it. |
| Assets | Every record names its tokens: `assets: { quoteSymbol: "mUSDT", quoteDecimals: 6, stocks: [{ ticker, symbol, decimals }] }`. Readers format amounts with these decimals. |
| **Token amounts** | **Strings of raw integer units** (no floats): quote (mUSDT) 6 decimals, stock 18 decimals, ETH 18 decimals (wei). Signed values allowed, e.g. `"-138464"`. |
| Quote amounts | `quoteIn`, `gross`, `net`, `gasBuy`, inventory `quote`, ... are mUSDT raw units. `"10232785"` = 10.232785 mUSDT. |
| Prices | `*E8` = quote per 1 stock token with 8 decimals, as a string. `"18000000000"` = 180.00 mUSDT. `ethPriceE8` = quote per 1 ETH. |
| Ratios | `*Bps` = integer basis points (100 bps = 1%). `gapBps` = (richest − cheapest) / cheapest; `deviationBps` = (pool mid − reference) / reference, signed. |
| Time | `*At` = ISO-8601 UTC, except leg `deadline` (unix seconds, string). Durations in ms (`*Ms`). |
| Reference price | `oracle.source` is `"api"` (price feed; `provider` names the upstream source, e.g. `"simulation"`, `"twelve_data"`) or `"onchain"` (the chain's MockOracle; `provider` is `null`). `ethPriceE8` always comes from the chain's ETH MockOracle. |
| Missing data | `null`, never omitted. Readers can rely on every key existing. |

### 2.2 Record shape

Source of truth: `toCycleRecord` in `bot/src/log/cycleRecord.ts` (the type is inferred from it). The
dashboard keeps a mirror in `dashboard/lib/types/cycle-record.ts`.

```ts
type CycleRecord = {
  schemaVersion: 3;
  cycleId: string;                  // UUID
  assets: { quoteSymbol: string; quoteDecimals: number; stocks: { ticker: string; symbol: string; decimals: number }[] };
  startedAt: string;
  finishedAt: string;
  mode: "DRY_RUN" | "LIVE";         // DRY_RUN = everything except sending transactions
  strategy: { id: string; role: "PRIMARY" };  // id: "baseline-v1"
  outcome: "NO_ACTION" | "WAIT" | "REJECTED" | "STALE" | "SKIPPED" | "SIMULATED" | "EXECUTED" | "PARTIAL" | "FAILED" | "HALTED";
  reasonCode: string;               // section 5
  ticker: string | null;            // stock the outcome refers to (traded / rejected / waited on); null if none stood out
  session: SessionInfo | null;      // US market session at cycle start; null if the cycle stopped before step 3
  timings: { monitorMs: number; strategyMs: number; riskMs: number | null; executionMs: number | null };

  markets: MarketSummary[];         // one per stock read this cycle
  market: MarketSnapshot | null;    // `ticker`'s market, else the stock with the widest gap; null only for BOT_RESTARTED_MID_CYCLE
  proposal: Proposal | null;        // the chosen stock's proposal; null when no stock was chosen
  risk: RiskVerdict | null;         // null when the chosen stock's proposal did not reach the risk engine
  costs: { estimated: Costs | null; actual: Costs | null }; // actual: only when both legs confirmed
  execution: Execution | null;      // null when the executor did not run; SIMULATED has legs with status NOT_SENT
  inventory: { before: Inventory[]; after: Inventory[] | null }; // after: only when a transaction was sent
  shadow: null;                     // reserved; always null
  breaker: { open: boolean; reason: string | null };
  errors: { stage: "MONITOR" | "STRATEGY" | "RISK" | "EXECUTION"; message: string }[]; // messages start with the ticker or venue name
};

type SessionInfo = {
  state: "OPEN" | "CLOSED";
  reason: "REGULAR_HOURS" | "WEEKEND" | "HOLIDAY" | "BEFORE_OPEN" | "AFTER_CLOSE" | "OUTSIDE_CALENDAR";
  nyDate: string;                   // New York local date, "2026-12-04"
  nyTime: string;                   // New York local time, "13:21"
};

type MarketSummary = {
  ticker: string;                   // "NVDA"
  stockSymbol: string;              // "mNVDA"
  gapBps: number | null;            // null with fewer than 2 active venues
  status: "NO_ACTION" | "WAIT" | "REJECTED" | "FAILED" | "APPROVED" | null; // null if the cycle stopped before the strategy
  reasonCode: string | null;
  priceError: string | null;        // set when the price API failed for this stock
};

type MarketSnapshot = {
  ticker: string;
  oracle: OracleReading | null;     // reference reading: the REFERENCE_CHAIN_ID venue, else the first readable one
  venues: Venue[];                  // venues read successfully, in config order (failed reads are in errors[])
  gapBps: number | null;            // (richest - cheapest) / cheapest among active venues
};

type Venue = {
  chainId: number;
  name: string;                     // chainName from the deployment file, e.g. "Sepolia" for 11155111
  blockNumber: number;
  poolId: string;                   // v4 pool id (SaucerSwap: the pool address)
  midPriceE8: string;               // from slot0
  deviationBps: number;             // pool mid vs this venue's oracle.stockPriceE8
  liquidity: string;
  hook: { paused: boolean; maxQuotePerSwap: string; maxStockPerSwap: string }; // "0" = unlimited
  stock: { uiMultiplier: string; pendingUiMultiplier: string | null; pendingEffectiveAt: string | null }; // ERC-8056, 1e18 = 1.0
  gas: {
    gasPriceWei: string;
    l1FeeWeiPerSwap: string | null; // OP-stack L1 data fee estimate; "0" on chains without one; null if the estimate failed
    swapGasUnits: string;           // per-swap gas the risk engine assumes on this chain (§6.2)
  };
  oracle: OracleReading;            // stock reference (API or this chain's MockOracle) + this chain's ETH price
};

type OracleReading = {
  stockPriceE8: string;
  ethPriceE8: string;
  updatedAt: string | null;         // API: observation time; onchain: the oracle's updatedAt
  ageSec: number;                   // API: wall clock - updatedAt; onchain: block timestamp - updatedAt
  source: "api" | "onchain";
  provider: string | null;          // API only: upstream source named by the feed
};

type Proposal = {
  action: "ARBITRAGE" | "NO_ACTION" | "WAIT";
  buyChainId: number | null;
  sellChainId: number | null;
  quoteIn: string | null;           // strategy's size; the risk engine re-quotes it independently
  expectedStockOut: string | null;
  expectedQuoteOut: string | null;
  expectedGross: string | null;
  waitUntil: string | null;         // WAIT only
  rationale: string | null;
  confidence: number | null;        // informational, never used by the risk engine; null for the baseline
  contextUsed: string[];            // empty for the baseline
};

type RiskVerdict = {
  approved: boolean;
  reasonCode: string;               // "APPROVED" or the first failing check's code
  checks: { code: string; name: string; pass: boolean; value: string | null; limit: string | null; detail: string }[]; // all 8, §5.2
};

type Costs = {                      // all amounts except stockOut / gasUnits* in mUSDT raw units
  quoteIn: string; stockOut: string; quoteOut: string;
  midEdge: string; lpFeeBuy: string; lpFeeSell: string; priceImpact: string;
  gross: string;                    // quoteOut - quoteIn = midEdge - lpFeeBuy - lpFeeSell - priceImpact
  gasUnitsBuy: string; gasUnitsSell: string;
  gasBuy: string; gasSell: string;  // execution gas + L1 data fee, valued at the chain's ETH oracle
  rebalanceReserve: string;         // quoteIn * REBALANCE_RESERVE_BPS
  net: string;                      // gross - gasBuy - gasSell - rebalanceReserve
};

type Execution = {
  legs: {
    side: "BUY" | "SELL";
    chainId: number;
    attempt: number;                // 1 = first send, 2 = retry
    status: "CONFIRMED" | "REVERTED" | "NOT_SENT" | "TIMEOUT";
    txHash: string | null;
    amountIn: string;
    minAmountOut: string;
    amountOut: string | null;       // from the router's SwapExecuted event
    deadline: string;               // unix seconds
    gasUsed: string | null;
    effectiveGasPriceWei: string | null;
    l1FeeWei: string | null;
    blockNumber: number | null;
    revertReason: string | null;    // "simulation: ...", "send failed: ...", "reverted on-chain: ...", "retry skipped: ...", "receipt timeout"
    quotedAmountOut: string;        // fresh quoter output right before signing
    simulatedAmountOut: string | null; // router simulation from the bot's address
    hookEvents: number;             // EquityMeshSwap events with the bot's executorTag (1 per confirmed v4 leg; 0 on SaucerSwap)
  }[];
  gapAfterBps: number | null;       // sell vs buy venue in the post-trade snapshot
};

type Inventory = {                  // one row per chain
  chainId: number;
  quote: string;                    // mUSDT
  eth: string;                      // native gas token, 18 decimals (HBAR on Hedera)
  stocks: Record<string, string>;   // ticker -> stock raw units
};
```

Notes:

- `timings.strategyMs` covers strategy **and** risk engine for all stocks (they run together per stock);
  `riskMs` is currently always `null`.
- `costs.actual` uses the receipts' `gasUsed`, `effectiveGasPrice` and `l1Fee`, the legs' real
  `amountOut`, and the pre-trade mid prices. Gas spent on a failed first attempt is added to that side.
- `inventory.after`: the traded stock is re-read once after the trade; the other stocks' balances are
  copied from `before`.

### 2.3 Example: a live NVDA trade

Real record `7de7b0d7-9956-400b-b85c-d4ae57ca9f4f` from the live API, 2026-12-04, US market open. The
NVDA pool on Base Sepolia was 2% above the feed price (183.60 vs 180.00 mUSDT); Unichain Sepolia and
Ethereum Sepolia were at the reference. The bot bought 9.544 mNVDA on Unichain Sepolia for 1,729.08 mUSDT
and sold it on Base Sepolia for 1,741.05 mUSDT: 10.23 mUSDT net after gas and the rebalance reserve.

**Abridged:** the Ethereum Sepolia entry is removed from `market.venues` and from both `inventory`
lists. Everything else is as served.

```json
{
  "schemaVersion": 3,
  "cycleId": "7de7b0d7-9956-400b-b85c-d4ae57ca9f4f",
  "assets": {
    "quoteSymbol": "mUSDT", "quoteDecimals": 6,
    "stocks": [
      { "ticker": "NVDA", "symbol": "mNVDA", "decimals": 18 },
      { "ticker": "AAPL", "symbol": "mAAPL", "decimals": 18 },
      { "ticker": "ZM", "symbol": "mZM", "decimals": 18 },
      { "ticker": "MSFT", "symbol": "mMSFT", "decimals": 18 }
    ]
  },
  "startedAt": "2026-12-04T18:21:39.188Z",
  "finishedAt": "2026-12-04T18:21:46.937Z",
  "mode": "LIVE",
  "strategy": { "id": "baseline-v1", "role": "PRIMARY" },
  "outcome": "EXECUTED",
  "reasonCode": "APPROVED",
  "ticker": "NVDA",
  "session": { "state": "OPEN", "reason": "REGULAR_HOURS", "nyDate": "2026-12-04", "nyTime": "13:21" },
  "timings": { "monitorMs": 3187, "strategyMs": 1035, "riskMs": null, "executionMs": 1845 },
  "markets": [
    { "ticker": "NVDA", "stockSymbol": "mNVDA", "gapBps": 200, "status": "APPROVED", "reasonCode": "APPROVED", "priceError": null },
    { "ticker": "AAPL", "stockSymbol": "mAAPL", "gapBps": 0, "status": "NO_ACTION", "reasonCode": "NO_GROSS_EDGE", "priceError": null },
    { "ticker": "ZM", "stockSymbol": "mZM", "gapBps": 0, "status": "NO_ACTION", "reasonCode": "NO_GROSS_EDGE", "priceError": null },
    { "ticker": "MSFT", "stockSymbol": "mMSFT", "gapBps": 0, "status": "NO_ACTION", "reasonCode": "NO_GROSS_EDGE", "priceError": null }
  ],
  "market": {
    "ticker": "NVDA",
    "oracle": { "stockPriceE8": "18000000000", "ethPriceE8": "300000000000", "updatedAt": "2026-12-04T18:21:20.000Z", "ageSec": 22, "source": "api", "provider": "simulation" },
    "venues": [
      {
        "chainId": 84532, "name": "Base Sepolia", "blockNumber": 67433154,
        "poolId": "0x429885e979bac1688506c8642a35143b457799a85841f32e89de73a53e233337",
        "midPriceE8": "18360000000", "deviationBps": 200, "liquidity": "37267799624996494",
        "hook": { "paused": false, "maxQuotePerSwap": "25000000000", "maxStockPerSwap": "152777777777777777777" },
        "stock": { "uiMultiplier": "1000000000000000000", "pendingUiMultiplier": null, "pendingEffectiveAt": null },
        "gas": { "gasPriceWei": "6000000", "l1FeeWeiPerSwap": "331069299260", "swapGasUnits": "160000" },
        "oracle": { "stockPriceE8": "18000000000", "ethPriceE8": "300000000000", "updatedAt": "2026-12-04T18:21:20.000Z", "ageSec": 22, "source": "api", "provider": "simulation" }
      },
      {
        "chainId": 1301, "name": "Unichain Sepolia", "blockNumber": 69556070,
        "poolId": "0x5d235ab798e5afea6e4cecdd2a21efb5126b3db7710770de8d2a4ee3e3f31667",
        "midPriceE8": "17999999999", "deviationBps": 0, "liquidity": "37267799624996494",
        "hook": { "paused": false, "maxQuotePerSwap": "25000000000", "maxStockPerSwap": "152777777777777777777" },
        "stock": { "uiMultiplier": "1000000000000000000", "pendingUiMultiplier": null, "pendingEffectiveAt": null },
        "gas": { "gasPriceWei": "1500000", "l1FeeWeiPerSwap": "658317259133", "swapGasUnits": "160000" },
        "oracle": { "stockPriceE8": "18000000000", "ethPriceE8": "300000000000", "updatedAt": "2026-12-04T18:21:20.000Z", "ageSec": 22, "source": "api", "provider": "simulation" }
      }
    ],
    "gapBps": 200
  },
  "proposal": {
    "action": "ARBITRAGE", "buyChainId": 1301, "sellChainId": 84532,
    "quoteIn": "1729084550", "expectedStockOut": "9544300412652832195", "expectedQuoteOut": "1741052986", "expectedGross": "11968436",
    "waitUntil": null, "rationale": "buy cheapest, sell richest; size maximises quoted gross", "confidence": null, "contextUsed": []
  },
  "risk": {
    "approved": true,
    "reasonCode": "APPROVED",
    "checks": [
      { "code": "ORACLE_STALE", "name": "Oracle freshness", "pass": true, "value": "22", "limit": "600", "detail": "max age 22s (limit 600s)" },
      { "code": "POOL_ORACLE_DEVIATION", "name": "Pool vs oracle deviation", "pass": true, "value": "200", "limit": "1000", "detail": "max 2.00% (limit 10.00%); Unichain Sepolia 179.99 mUSDT, Base Sepolia 183.60 mUSDT" },
      { "code": "SIZE_ABOVE_MAX", "name": "Max notional", "pass": true, "value": "1729084550", "limit": "20000000000", "detail": "1,729.08 mUSDT (limit 20,000.00 mUSDT)" },
      { "code": "INSUFFICIENT_INVENTORY", "name": "Inventory available", "pass": true, "value": null, "limit": null, "detail": "400,000.00 mUSDT + 0.019980 ETH on Unichain Sepolia | 555.5555 mNVDA + 0.019971 ETH on Base Sepolia" },
      { "code": "VENUE_PAUSED", "name": "Venues not paused (hook)", "pass": true, "value": null, "limit": null, "detail": "Unichain Sepolia live | Base Sepolia live" },
      { "code": "HOOK_LIMIT_EXCEEDED", "name": "Within hook swap limits", "pass": true, "value": null, "limit": null, "detail": "buy cap 25,000.00 mUSDT / 152.7777 mNVDA; sell cap 152.7777 mNVDA / 25,000.00 mUSDT" },
      { "code": "NO_GROSS_EDGE", "name": "Gross edge after LP fees", "pass": true, "value": "11968436", "limit": "0", "detail": "11.96 mUSDT" },
      { "code": "NET_PROFIT_BELOW_MINIMUM", "name": "Net profit >= minimum", "pass": true, "value": "10232785", "limit": "1000000", "detail": "10.23 mUSDT (min 1.00 mUSDT)" }
    ]
  },
  "costs": {
    "estimated": {
      "quoteIn": "1729084550", "stockOut": "9544300412652832195", "quoteOut": "1741052986",
      "midEdge": "34581691", "lpFeeBuy": "5187253", "lpFeeSell": "5257000", "priceImpact": "12169002", "gross": "11968436",
      "gasUnitsBuy": "160000", "gasUnitsSell": "160000", "gasBuy": "2694", "gasSell": "3873",
      "rebalanceReserve": "1729084", "net": "10232785"
    },
    "actual": {
      "quoteIn": "1729084550", "stockOut": "9544300412652832195", "quoteOut": "1741052986",
      "midEdge": "34581691", "lpFeeBuy": "5187253", "lpFeeSell": "5257000", "priceImpact": "12169002", "gross": "11968436",
      "gasUnitsBuy": "151649", "gasUnitsSell": "151930", "gasBuy": "2884", "gasSell": "3793",
      "rebalanceReserve": "1729084", "net": "10232675"
    }
  },
  "execution": {
    "legs": [
      {
        "side": "BUY", "chainId": 1301, "attempt": 1, "status": "CONFIRMED",
        "txHash": "0x93a399bd797240bab31529f5cf08318f5fc16696b9e03f08104db93c6df413e8",
        "amountIn": "1729084550", "minAmountOut": "9496578910589568034", "amountOut": "9544300412652832195", "deadline": "1796408623",
        "gasUsed": "151649", "effectiveGasPriceWei": "1500000", "l1FeeWei": "734140168429", "blockNumber": 69556077, "revertReason": null,
        "quotedAmountOut": "9544300412652832195", "simulatedAmountOut": "9544300412652832195", "hookEvents": 1
      },
      {
        "side": "SELL", "chainId": 84532, "attempt": 1, "status": "CONFIRMED",
        "txHash": "0x9b3ac2650ac2b3f7c4712eb9a62554eb8f5bfbe7e3e07feaf6fbb213e3f31c04",
        "amountIn": "9544300412652832195", "minAmountOut": "1732347721", "amountOut": "1741052986", "deadline": "1796408623",
        "gasUsed": "151930", "effectiveGasPriceWei": "6000000", "l1FeeWei": "352937384210", "blockNumber": 67433178, "revertReason": null,
        "quotedAmountOut": "1741052986", "simulatedAmountOut": "1741052986", "hookEvents": 1
      }
    ],
    "gapAfterBps": 129
  },
  "inventory": {
    "before": [
      { "chainId": 84532, "quote": "400000000000", "eth": "19971202719403519",
        "stocks": { "NVDA": "555555555555555555555", "AAPL": "416666666666666666666", "ZM": "1250000000000000000000", "MSFT": "243902439024390243902" } },
      { "chainId": 1301, "quote": "400000000000", "eth": "19980020475187155",
        "stocks": { "NVDA": "555555555555555555555", "AAPL": "416666666666666666666", "ZM": "1250000000000000000000", "MSFT": "243902439024390243902" } }
    ],
    "after": [
      { "chainId": 84532, "quote": "401741052986", "eth": "19969938202019309",
        "stocks": { "NVDA": "546011255142902723360", "AAPL": "416666666666666666666", "ZM": "1250000000000000000000", "MSFT": "243902439024390243902" } },
      { "chainId": 1301, "quote": "400000000000", "eth": "19980020475187155",
        "stocks": { "NVDA": "555555555555555555555", "AAPL": "416666666666666666666", "ZM": "1250000000000000000000", "MSFT": "243902439024390243902" } }
    ]
  },
  "shadow": null,
  "breaker": { "open": false, "reason": null },
  "errors": []
}
```

How to read it:

- Cost identity: 34.58 mid edge − 5.19 − 5.26 LP fees − 12.17 price impact = 11.97 gross; − 0.003 − 0.004
  gas − 1.73 reserve = 10.23 net. Estimated and actual net differ by 0.0001 mUSDT (real gas).
- `minAmountOut` = quote − 50 bps; the quote, the simulation and the fill were identical.
- The Unichain Sepolia row of `inventory.after` still shows the pre-trade balances (even the ETH), although
  the buy leg confirmed: the post-trade read is a single best-effort read, and that chain's public RPC
  most likely answered from a block before the trade. `gapAfterBps` (129) uses the same read. Readers
  should treat both as approximate.
- A typical production record in DRY_RUN outside a gap looks like this: `mode: "DRY_RUN"`,
  `outcome: "NO_ACTION"`, `reasonCode: "NO_GROSS_EDGE"`, `ticker: null`, `proposal: null`, every
  `markets[]` entry `NO_ACTION` / `NO_GROSS_EDGE` with `gapBps: 0`, `inventory.after: null`, and
  sometimes a `MONITOR` error such as `"Sepolia: HTTP request failed."` with that venue missing from
  `market.venues`.

### 2.4 What readers derive from it

| Metric | Derived from |
|---|---|
| Opportunities detected | records with `proposal.action == "ARBITRAGE"`; per stock: `markets[].status` in `APPROVED` / `REJECTED` |
| Approvals / rejections by reason | `risk.approved`, `reasonCode`, `markets[].reasonCode` |
| Estimated vs realized net | `costs.estimated.net` vs `costs.actual.net` (format with `assets.quoteDecimals`) |
| Execution success rate | `outcome` `EXECUTED` vs `PARTIAL` / `FAILED` in `LIVE` records (`SIMULATED` = DRY_RUN approvals) |
| Detection-to-decision time | `timings.monitorMs + timings.strategyMs` |
| Gap before vs after | `market.gapBps` vs `execution.gapAfterBps` |
| Trading allowed | `session.state` (and the `MARKET_CLOSED` reason code) |

On-chain cross-check: every confirmed v4 leg also emits `SwapExecuted` (router, authenticated trader) and
`EquityMeshSwap` (hook, with `executorTag` = `bytes32("equitymesh-baseline-bot")`). The indexer stores
these swaps independently of the bot.

---

## 3. Execution and failed-leg policy

Implemented in `bot/src/executor/executor.ts`. One executor serves all stocks.

### 3.1 Before sending (freshness gate)

| Rule | Default | If violated |
|---|---|---|
| Approval age (risk verdict to executor) | ≤ `APPROVAL_MAX_AGE_SEC` (15 s) | `STALE` / `APPROVAL_STALE`: nothing sent; the next tick re-evaluates |
| In-flight transactions | at most **one** per chain, across all stocks (same bot account) | `SKIPPED` / `TX_IN_FLIGHT`: nothing sent |
| Quote per leg | re-quoted right before signing (buy: `quoteIn`; sell: the risk engine's quoted stock amount) | — |
| `minAmountOut` | fresh quote − `MAX_SLIPPAGE_BPS` (50 bps) | enforced on-chain by the router (`InsufficientOutput`) |
| `deadline` | now + `DEADLINE_SEC` (120 s) | enforced on-chain by the router (`DeadlineExpired`) |
| **Pre-send simulation** | both legs simulated (`eth_call` of the router from the bot's address, with the real min-out and deadline) | `FAILED` / `LEG_SIMULATION_FAILED`: **nothing sent**, decoded revert in `revertReason` |

Balances (input token on each leg, ETH ≥ 3× the leg's estimated fee) are checked by the risk engine
(`INSUFFICIENT_INVENTORY`), not again by the executor.

DRY_RUN stops after the simulation (`SIMULATED`), so a dry run proves the exact transactions would succeed
at that block. In LIVE mode both legs are sent at the same time; they are on different chains, so their
nonces are independent. Each swap passes `hookData = abi.encode(executorTag)`.

### 3.2 Outcome matrix

| Buy leg | Sell leg | `outcome` / `reasonCode` | Exposure after | Bot action |
|---|---|---|---|---|
| confirmed | confirmed | `EXECUTED` / `APPROVED` | Balanced (stock moved between chains) | Normal |
| confirmed | reverted | `PARTIAL` / `LEG_FAILED` (if the retry fails) | **Long** the stock on the buy chain | One retry of the sell leg (§3.3), else breaker opens |
| reverted | confirmed | `PARTIAL` / `LEG_FAILED` (if the retry fails) | **Short** the stock vs target on the sell chain | One retry of the buy leg (§3.3), else breaker opens |
| reverted | reverted | `FAILED` / `BOTH_LEGS_FAILED` | Unchanged (only gas spent) | Continue; counts toward the consecutive-failure breaker |
| timeout | any | `HALTED` / `LEG_TIMEOUT_UNRESOLVED` | Unknown | **Never resend blindly.** The receipt is awaited for up to 90 s. If still unknown, the chain stays marked in flight (later trades touching it are `SKIPPED`), the breaker opens and stores the tx hash. The operator checks the hash on the explorer, then restarts with `--resume`. |

"Reverted" includes a failed send, the router's own guards (`InsufficientOutput`, `DeadlineExpired`) and
the hook's (`SwapsPaused`, `SwapExceedsLimit`). For an on-chain revert the bot re-simulates the call to
name the error. Hook errors wrapped by the PoolManager are unwrapped to their name.

### 3.3 Single retry rule

Only for a one-sided fill, only once, only for the failed leg:

1. Read the failed venue's hook state; skip if paused.
2. Re-quote the failed leg with the same input amount.
3. Project the realized net = (confirmed leg actual) + (retry quote) − all gas so far − rebalance reserve.
   Skip if it is below `−MAX_RETRY_LOSS` (default −5 mUSDT).
4. Simulate the retry (this also covers the hook limits); skip if it would revert.
5. Send with a fresh min-out and deadline. It is logged as an extra entry in `execution.legs` with `attempt: 2`.
6. If the retry is skipped or fails: `outcome: "PARTIAL"`, `reasonCode: "LEG_FAILED"`, and the breaker opens.

**No automatic unwind.** Reversing the confirmed leg pays the LP fee and price impact again; a human
decision is safer. Because the bot holds inventory on every chain, a one-sided fill is an exposure, not a
loss of funds. A leg on Ethereum Sepolia (12 s blocks) confirms later than one on an L2 (~2 s), so
one-sided windows are longer on routes through Sepolia.

### 3.4 Circuit breaker

```mermaid
flowchart LR
    T1["Unresolved PARTIAL"] --> OPEN
    T2["MAX_CONSECUTIVE_FAILED execution failures in a row"] --> OPEN
    T3["Realized net over 24 h below -MAX_DAILY_LOSS"] --> OPEN
    T4["Inventory on any chain below the minimum"] --> OPEN
    T5["Receipt timed out (tx hash kept)"] --> OPEN
    OPEN["Breaker OPEN<br/>monitor + log only,<br/>no new trades"] -->|"operator: --resume"| CLOSED["Breaker CLOSED"]
```

| `breaker.reason` | Trigger |
|---|---|
| `UNRESOLVED_PARTIAL` | A cycle ended `PARTIAL` |
| `LEG_TIMEOUT_UNRESOLVED` | A receipt timed out; the hash is kept in `pendingTx` and printed on `--resume` |
| `CONSECUTIVE_FAILURES` | `MAX_CONSECUTIVE_FAILED` cycles in a row ended `FAILED` with `BOTH_LEGS_FAILED`, `LEG_SIMULATION_FAILED` or `EXECUTION_ERROR`; any `EXECUTED` resets the count |
| `DAILY_LOSS_LIMIT` | Sum of realized `net` over the last 24 h below `−MAX_DAILY_LOSS` |
| `LOW_INVENTORY` | After any cycle, on any chain: mUSDT below `MIN_INVENTORY_QUOTE`, or any stock's value (balance × reference price) below `MIN_INVENTORY_STOCK_VALUE`. The traded stock uses its post-trade read. |

While open, the bot keeps monitoring and writing records with `outcome: "HALTED"`,
`reasonCode: "CIRCUIT_BREAKER_OPEN"` and `breaker.open: true`, so readers see it is alive but not trading.
**Resume is manual only:** `npm start -- --resume` (closes the breaker, clears the failure count and
`pendingTx`, keeps the PnL history).

RPC errors, `PRICE_SOURCE_ERROR`, `STALE`, `SKIPPED`, `REJECTED` and strategy or risk errors do **not**
count toward the breaker; the next tick simply tries again.

State file `bot/state/breaker.json` (persisted, so a restart never closes an open breaker):

```ts
type BreakerState = {
  version: 3;                       // a file with any other version is refused at startup
  open: boolean;
  reason: string | null;            // table above
  detail: string | null;            // e.g. "BUY#1@1301:CONFIRMED, SELL#1@84532:REVERTED, SELL#2@84532:NOT_SENT"
  openedAt: string | null;
  consecutiveFailed: number;
  pnl: { at: string; net: string }[];                          // realized net per executed cycle (mUSDT raw), last 24 h
  pendingTx: { chainId: number; hash: string; since: string }[]; // receipts that never arrived
};
```

---

## 4. Strategy interface

`bot/src/strategy/types.ts`. A strategy sees one stock's snapshot at a time and returns a proposal; it
never holds keys, never sends transactions, and can read but not change the policy.

```ts
interface Strategy {
  id: string;                                   // "baseline-v1"
  propose(input: StrategyInput): Promise<Proposal>;
}

type StrategyInput = {
  market: MarketSnapshot;                       // in-memory (bigint) form of §2.2 for ONE stock; venues carry bot balances (`bot`)
  policy: Readonly<Policy>;                     // §6.1, in raw units
  context: StrategyContext;
  quote: (chainId: number, quoteToStock: boolean, amountIn: bigint) => Promise<bigint>; // live V4Quoter (SaucerSwap: QuoterV2)
};

type StrategyContext = {
  pendingCorporateActions: { chainId: number; currentUiMultiplier: bigint; pendingUiMultiplier: bigint; effectiveAt: bigint }[];
  oracleAgeSec: number;                         // max over the stock's venues
  marketSession: "OPEN" | "CLOSED" | "UNKNOWN"; // from the US calendar (§7.2)
  recentCycles: { startedAt: string; outcome: string; reasonCode: string; gapBps: number | null }[]; // last 10 records of cycles.jsonl
};
```

The in-memory proposal also carries `strategyId`, a `reasonCode` (`PROPOSED` for `ARBITRAGE`, else the
`NO_ACTION` / `WAIT` reason) and free-form `diagnostics`; these are not written to the record.

### 4.1 Baseline (`baseline-v1`)

The only strategy the bot runs; it is always `PRIMARY`. Reference implementation:
`contracts/test/fork/ForkArbBase.sol` (`_strategy`, `_optimalSize`); bot implementation:
`bot/src/strategy/baseline.ts`.

1. Fewer than two active venues → `NO_ACTION` / `INSUFFICIENT_ACTIVE_VENUES`.
2. Route: cheapest active venue → richest active venue (ties keep config order, so equal prices give a
   0 bps gap, never a self-route).
3. Size: ternary search on gross profit with a local copy of the v4 swap math, between $10 and the
   smaller of the bot's mUSDT on the buy chain and the buy hook's quote cap (precision $0.01). The size
   is then shrunk to fit both hooks' stock caps, the sell hook's quote cap and the bot's stock on the
   sell chain. No positive gross at any size → `NO_ACTION` / `NO_GROSS_EDGE`.
4. Confirm the chosen size with two live quoter calls. Quoted gross ≤ 0 → `NO_ACTION` / `NO_GROSS_EDGE`;
   else `ARBITRAGE`.

The baseline ignores `context`. `WAIT`, `waitUntil`, `confidence`, `contextUsed` and `shadow` exist in
the interface and the record for a context-aware strategy, which is not built; with the baseline they
are always empty or `null`.

### 4.2 Risk engine

`bot/src/risk/riskEngine.ts`, a port of `ForkArbBase._riskEngine` + `_hookChecks`. It never trusts the
proposal's expected amounts: it re-quotes both legs (buy with `quoteIn`, sell the quoted stock out),
re-reads both hooks (pause flag and limits), recomputes the full cost model, and runs all eight checks
in a fixed order (§5.2). The first failing check is the `reasonCode`. All checks are always logged.

---

## 5. Reason codes

### 5.1 Cycle reason codes

| Code | Outcome | Set by |
|---|---|---|
| `APPROVED` | `EXECUTED` / `SIMULATED` | risk engine (kept by the executor when it succeeds) |
| `NO_GROSS_EDGE` | `NO_ACTION` (or `REJECTED`, §5.2) | strategy / risk engine |
| `INSUFFICIENT_ACTIVE_VENUES` | `NO_ACTION` | strategy (fewer than two readable, unpaused venues) |
| `BELOW_MIN_GAP` | `NO_ACTION` | cycle: the stock's gap is below the minimum gap set through the control API (§6.4) |
| `NO_OPPORTUNITY` | `NO_ACTION` | cycle: no trade, and the stocks had different reasons (see `markets[]`) |
| `MARKET_CLOSED` | `NO_ACTION` | cycle: `MARKET_HOURS=enforce` and the US market is closed |
| `ORACLE_STALE` ... `NET_PROFIT_BELOW_MINIMUM` | `REJECTED` | risk engine, §5.2 |
| `APPROVAL_STALE` | `STALE` | freshness gate |
| `TX_IN_FLIGHT` | `SKIPPED` | freshness gate |
| `LEG_SIMULATION_FAILED` | `FAILED` | executor (nothing sent) |
| `BOTH_LEGS_FAILED` | `FAILED` | executor |
| `LEG_FAILED` | `PARTIAL` | executor |
| `LEG_TIMEOUT_UNRESOLVED` | `HALTED` | executor |
| `CIRCUIT_BREAKER_OPEN` | `HALTED` | cycle |
| `RPC_ERROR` | `FAILED` | monitor (no venue readable for any stock) |
| `PRICE_SOURCE_ERROR` | `FAILED` | monitor (price API unreachable or invalid for that stock; it trades nothing; breaker unaffected). The cycle outcome is `FAILED` only if every stock failed. |
| `STRATEGY_ERROR` | `FAILED` | strategy threw (e.g. a quoter RPC call failed) |
| `RISK_ERROR` | `FAILED` | risk engine threw |
| `EXECUTION_ERROR` | `FAILED` | executor threw unexpectedly |
| `BOT_RESTARTED_MID_CYCLE` | `FAILED` | startup |

Per-stock codes (including `PRICE_SOURCE_ERROR`, `STRATEGY_ERROR` and `RISK_ERROR` for one stock) appear
in `markets[].reasonCode`; details go to `errors[]` with the stage. Breaker reasons are listed in §3.4.

### 5.2 Risk checks (in order)

| # | Code | Passes when |
|---|---|---|
| 1 | `ORACLE_STALE` | max reference age of the two venues ≤ `MAX_API_PRICE_AGE_SEC` (API) or `MAX_ORACLE_AGE_SEC` (on-chain) |
| 2 | `POOL_ORACLE_DEVIATION` | max \|pool mid − reference\| of the two venues ≤ `MAX_POOL_ORACLE_DEVIATION_BPS` |
| 3 | `SIZE_ABOVE_MAX` | `quoteIn` ≤ `MAX_NOTIONAL` |
| 4 | `INSUFFICIENT_INVENTORY` | buy chain mUSDT ≥ `quoteIn`, sell chain stock ≥ quoted stock out, ETH ≥ 3× the estimated swap fee on each chain |
| 5 | `VENUE_PAUSED` | neither hook is paused |
| 6 | `HOOK_LIMIT_EXCEEDED` | both legs within the hooks' per-swap quote and stock caps (`0` = unlimited) |
| 7 | `NO_GROSS_EDGE` | estimated gross > 0 |
| 8 | `NET_PROFIT_BELOW_MINIMUM` | estimated net ≥ `MIN_NET_PROFIT` |

The order and codes match `contracts/test/fork/ForkArbBase.sol`, so fork-test logs and live logs are comparable.

---

## 6. Config and commands

### 6.1 Environment keys

Validated with zod in `bot/src/config/env.ts`; only these keys are read. Precedence: shell environment >
`bot/.env` > `contracts/.env` (or the file named by `SECRETS_ENV_FILE`). The `.env` files are read
without loading them into `process.env`, so other keys in them never reach the bot process. Amount keys
are **whole mUSDT** (plain decimals allowed, e.g. `1.25`) and are converted to raw units (6 decimals).
All policy values are read-only for the strategy.

| Key | Default | Note |
|---|---|---|
| `BOT_PRIVATE_KEY` | required | Lives in `contracts/.env`. Must control the `bot` address in every deployment file. Never logged. |
| `BASE_SEPOLIA_RPC_URL` | `https://base-sepolia-rpc.publicnode.com` | |
| `UNICHAIN_SEPOLIA_RPC_URL` | `https://sepolia.unichain.org` | |
| `SEPOLIA_RPC_URL` | `https://ethereum-sepolia-rpc.publicnode.com` | |
| `HEDERA_TESTNET_RPC_URL` | `https://testnet.hashio.io/api` | Used only when `contracts/deployments/296.json` exists |
| `DB_ENABLED` | `true` | Also write cycles to SQLite |
| `DATABASE_URL` / `DATABASE_AUTH_TOKEN` | unset | Unset URL = `<repo>/data/equitymesh.db` |
| `DRY_RUN` | `true` | Must be `false` **and** `--live` passed to send transactions |
| `CYCLE_INTERVAL_SEC` | `15` | Next tick starts this long after the previous one **started**; cycles never overlap |
| `REFERENCE_CHAIN_ID` | `84532` | Whose reading fills the top-level `market.oracle`; must be a configured chain |
| `STOCKS` | unset (all) | Comma-separated tickers, e.g. `NVDA,AAPL`. A stock needs pools on at least two chains. |
| `MARKET_HOURS` | `enforce` | `enforce` / `off` (§7.2) |
| `PRICE_SOURCE` | `api` | `api` (price feed) / `onchain` (MockOracles) |
| `PRICE_API_FORMAT` | `equity-oracle` | Response format of the feed; one alternative exists (§7.1) |
| `PRICE_API_BASE_URL` | `http://127.0.0.1:3000` | Server root of the feed (the alternative format has its own default, §7.1) |
| `PRICE_API_EXCHANGE` | `NASDAQ` | Exchange in the price URL and response |
| `PRICE_API_QUOTE` | `USD` | Expected quote currency; checked only with the alternative format |
| `MIN_NET_PROFIT` | `1` | mUSDT |
| `MAX_NOTIONAL` | `20000` | mUSDT; below the hooks' 25,000 mUSDT per-swap cap, so `SIZE_ABOVE_MAX` fires first |
| `MAX_API_PRICE_AGE_SEC` | `600` | Freshness limit with `PRICE_SOURCE=api` |
| `MAX_ORACLE_AGE_SEC` | `3600` | Freshness limit with `PRICE_SOURCE=onchain` |
| `MAX_POOL_ORACLE_DEVIATION_BPS` | `1000` | |
| `MAX_SLIPPAGE_BPS` | `50` | min-out vs fresh quote |
| `REBALANCE_RESERVE_BPS` | `10` | Cost reserve for moving inventory back between chains |
| `DEADLINE_SEC` | `120` | |
| `APPROVAL_MAX_AGE_SEC` | `15` | Freshness gate |
| `MAX_RETRY_LOSS` | `5` | mUSDT (§3.3) |
| `MAX_DAILY_LOSS` | `25` | mUSDT over 24 h (§3.4) |
| `MAX_CONSECUTIVE_FAILED` | `3` | §3.4 |
| `MIN_INVENTORY_QUOTE` | `10000` | mUSDT per chain |
| `MIN_INVENTORY_STOCK_VALUE` | `10000` | Value in mUSDT per stock per chain, at the reference price |

Retired keys (listed in `RENAMED_ENV_KEYS` in `env.ts`) are rejected at startup with a hint naming the
replacement, so an override is never dropped silently.

### 6.2 Chains and fixed values

From `bot/src/config/chains.ts` and the code:

| Chain | Id | Venue | Fee model | Swap gas assumed |
|---|---|---|---|---|
| Base Sepolia | 84532 | Uniswap v4 + `EquityMeshHook` | live gas price + OP-stack L1 data fee | 160,000 |
| Unichain Sepolia | 1301 | Uniswap v4 + `EquityMeshHook` | live gas price + OP-stack L1 data fee | 160,000 |
| Ethereum Sepolia | 11155111 | Uniswap v4 + `EquityMeshHook` | live gas price | 300,000 |
| Hedera testnet (optional) | 296 | SaucerSwap V2 | live gas price | 400,000 |

Measured router swaps are about 152k gas on the two L2s (151,649 and 151,930 in §2.3) and about 272k on
Ethereum Sepolia; the assumptions add headroom. Actual costs always use the receipt's `gasUsed`.

Hedera (SaucerSwap V2, `bot/src/chain/saucer.ts`) differences: quotes via `QuoterV2`, swaps via
`SwapRouter.exactInput`; there is no hook, so pause and per-swap limits come from `venueLimits` in the
deployment file and `hookEvents` is 0; HTS stocks have 8 decimals and are converted to the bot's
18-decimal units at the venue boundary (pool state included); the `eth` fields hold HBAR, priced by the
deployment's `ethOracle`; calls are made one by one (no Multicall3).

| Fixed value | Value |
|---|---|
| Receipt timeout | 90 s, then `LEG_TIMEOUT_UNRESOLVED` |
| ETH buffer per leg (risk check 4) | 3× the estimated swap fee |
| Baseline size range | $10 minimum, $0.01 search precision |
| Price API timeout | 5 s |
| RPC client | 2 retries, 15 s timeout |
| Strategy context | last 10 cycles |
| Executor tag | `bytes32("equitymesh-baseline-bot")` |

### 6.3 Commands and deployment

```bash
npm run bot:once                        # one cycle, DRY_RUN (= npm run once -w bot)
npm run bot                             # loop every CYCLE_INTERVAL_SEC, DRY_RUN
npm run bot:snapshot                    # read-only market tables, no strategy (-- --json for raw snapshots)
npm run bot:price-stub                  # local price API on 127.0.0.1:8787
npm start -w bot -- --resume            # close an open breaker first (operator action)
DRY_RUN=false npm start -w bot -- --live  # LIVE: sends transactions (owner's OK required)
```

- LIVE needs **both** `DRY_RUN=false` and `--live`. `DRY_RUN=false` without `--live` refuses to start;
  `--live` with `DRY_RUN=true` is ignored with a note.
- Ctrl+C (or SIGTERM) finishes the current cycle, then exits; a second Ctrl+C forces the exit.
- With `--once`, the exit code is 1 when the cycle ended `FAILED`, `PARTIAL` or `HALTED`.
- Production: the `bot` service in `docker-compose.yml` runs `tsx src/cli/run.ts --live` with `MARKET_HOURS=off`,
  `PRICE_API_BASE_URL=http://feed:3000` (the feed container) and public RPCs for Unichain and Sepolia.
  `DRY_RUN` comes from `deploy/ops.defaults.env` (`true`) unless `ops.env` on the server sets `DRY_RUN=false`,
  so a deploy never switches the bot to LIVE by itself. `cycles.jsonl` is kept in the data volume
  (`data/bot-logs`), and the database in `data/`.

### 6.4 Control settings (changed while the bot runs)

At the start of every cycle the bot loads the control settings from the database
(`packages/db/src/control.ts`, written through the control API: [CONTROL_API.md](CONTROL_API.md)):

| Setting | Effect in the cycle |
|---|---|
| Paused chain / focus | The chain's venues are left out before the monitor runs: not read, not traded. A stock left with one venue reports `INSUFFICIENT_ACTIVE_VENUES` |
| Minimum net profit (global or per stock) | Replaces `MIN_NET_PROFIT` for that stock in the risk engine when it is higher; never lower |
| Minimum gap (global or per stock, basis points) | A stock whose gap is below it ends the cycle as `NO_ACTION` / `BELOW_MIN_GAP` before the strategy runs. When the gap is unknown (fewer than two venues) the strategy reports that instead |

Rules the bot applies itself, whatever is stored: at least two chains stay active (otherwise the pause / focus is
ignored and reported), a threshold above 50 mUSDT or not a number is ignored, a minimum gap above 500 bps or not a whole number is
ignored, and a read error means "no settings".
The console prints a `control:` line when what is applied changes. No other policy value can be changed at run time.
The noise trader (`src/cli/noise.ts`, see the bot README) and a future chat AI ([AI_SPEC.md](AI_SPEC.md)) never touch
the cycle itself.

---

## 7. Reference price and market hours

### 7.1 Reference price

The risk engine needs a stock reference price per stock (`ORACLE_STALE`, `POOL_ORACLE_DEVIATION`,
`LOW_INVENTORY`). With `PRICE_SOURCE=api` (default) it comes from the team price feed (`feed/`, see
[PRICE_API.md](PRICE_API.md) and [feed/README.md](../feed/README.md)):

```
GET <PRICE_API_BASE_URL>/api/v1/prices/symbol/<PRICE_API_EXCHANGE>/<TICKER>
e.g. http://127.0.0.1:3000/api/v1/prices/symbol/NASDAQ/NVDA

{"symbol":"NVDA","exchange":"NASDAQ","price":"18000000000","observed_at":1796408480,"source":"simulation","active":1, ...}
```

| Field | Use |
|---|---|
| `symbol`, `exchange` | must match the request, else the response is rejected |
| `price` | integer string, USD with 8 decimals → `stockPriceE8` (integer math only, never a float) |
| `observed_at` | unix seconds → `updatedAt`; `ageSec` = wall clock − `observed_at` |
| `source` | → `provider` in the record |
| `active` | `0` / `false` → rejected (feed has the stock disabled) |
| `market_open` | ignored; the bot uses its own calendar (§7.2) |

- One GET per stock per cycle, 5 s timeout. Any HTTP, JSON, format or identity problem →
  `PRICE_SOURCE_ERROR` for that stock (it trades nothing; the other stocks continue).
- The API price replaces the stock price on every venue of that stock, and `deviationBps` is computed
  against it. `ethPriceE8` stays the chain's ETH MockOracle (`ethOracle` in the deployment file), used
  to value gas.
- `PRICE_SOURCE=onchain` uses each chain's stock MockOracle (`stockOracle` in the deployment file) and
  `MAX_ORACLE_AGE_SEC`. Useful for rehearsals with `contracts/script` price shocks.
- The feed also pushes its prices to a `PriceOracle` contract on each chain (`feed/oracles.json`). The bot
  does not read those contracts.
- `npm run price-stub -w bot` serves prices on `127.0.0.1:8787` from a JSON file, for local testing without
  the feed (`PRICE_API_BASE_URL=http://127.0.0.1:8787`).

Only one feed may push prices (it signs with the deployer wallet). A bot on a laptop should point
`PRICE_API_BASE_URL` at the public API (`https://api-equitymesh.projectdeadwood.my.id`) instead of
starting a second feed.

### 7.2 US market hours

`bot/src/market/usSession.ts`. The session is OPEN during NYSE regular hours: 09:30–16:00
America/New_York, Monday to Friday, minus exchange holidays, with 13:00 early closes. Daylight saving
time comes from the time zone database. The holiday and early-close lists cover 2026 and 2027; outside
those years the session is reported `CLOSED` / `OUTSIDE_CALENDAR` (fails safe).

| `MARKET_HOURS` | Behaviour |
|---|---|
| `enforce` (default) | While CLOSED the cycle stops after the monitor: `NO_ACTION` / `MARKET_CLOSED`. |
| `off` | The session is still computed and logged (`session`), but trading is allowed at any time. For testnet demos; production uses it (§6.3). |
