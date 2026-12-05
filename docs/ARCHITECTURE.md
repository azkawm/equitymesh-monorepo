# EquityMesh: Architecture

> **Core principle:** AI proposes, deterministic risk controls validate, and an executor performs approved actions.
> The MVP runs a **deterministic baseline strategy (no AI)** in the AI's slot. That baseline is what the AI will later be measured against.

**Status legend** used throughout:

| Tag | Meaning |
|---|---|
| ✅ **Live** | Deployed / running on the testnets (Base Sepolia, Unichain Sepolia, Ethereum Sepolia) and verified with real transactions |
| 🧪 **Tested** | Implemented and covered by Foundry unit/fork tests (not a separate deployed service) |
| 🛠️ **Planned** | Designed, not built yet |

---

## 1. Contract architecture

### 1.1 Components

```mermaid
flowchart TB
    subgraph EM["EquityMesh contracts (this repo)"]
        IDR["MockIDR (mIDR)<br/>ERC-20, 2 decimals"]
        STK["MockStock8056 (mMTLA)<br/>ERC-20 + ERC-8056 Scaled UI Amount<br/>18 decimals"]
        ORA["MockOracle x2<br/>mMTLA / IDR and ETH / IDR<br/>Chainlink-style reads"]
        HOOK["EquityMeshHook<br/>Uniswap v4 hook"]
        ROUTER["EquityMeshRouter<br/>swaps + owner-only liquidity"]
    end

    subgraph UNI["Uniswap v4 (pre-deployed by Uniswap)"]
        PM["PoolManager<br/>singleton, holds all pool state"]
        Q["V4Quoter"]
        SV["StateView"]
    end

    F["CREATE2 factory<br/>0x4e59...956C"]
    OWNER(["Deployer / owner EOA"])
    TRADER(["Bot / noise-trader EOA"])

    TRADER -->|"swapExactInputSingle"| ROUTER
    OWNER -->|"modifyLiquidity (onlyOwner)"| ROUTER
    ROUTER -->|"unlock, swap, modifyLiquidity, settle, take"| PM
    PM -->|"beforeInitialize, beforeSwap, afterSwap"| HOOK
    PM ---|"pool currencies"| IDR
    PM ---|"pool currencies"| STK
    OWNER -->|"setPaused, setSwapLimit"| HOOK
    OWNER -->|"setPrice"| ORA
    OWNER -->|"mint, setUIMultiplier"| STK
    OWNER -->|"mint"| IDR
    F -.->|"deploys at flag-encoded address"| HOOK
    TRADER -.->|"quote before trading"| Q
    Q -.->|"simulated swap"| PM
    TRADER -.->|"read price / liquidity"| SV
```

| Contract | Role | Upgradeable | Admin |
|---|---|---|---|
| `MockIDR` | Quote asset: Mock IDR (mIDR), **2 decimals** like IDRX. Testnet only. | No | Owner can `mint` |
| `MockStock8056` | Synthetic tokenized stock (18 decimals), deployed as Mock MTLA (mMTLA), implementing **ERC-8056**: a display-only UI multiplier for corporate actions like splits. Raw balances (what pools use) never change. | No | Owner can `mint`, `setUIMultiplier`, `cancelUIMultiplierUpdate` |
| `MockOracle` | Reference price feed (`latestRoundData`, 8 decimals). One for mMTLA / IDR (700) and one for ETH / IDR (gas costing, placeholder 50,000,000). | No | Owner can `setPrice` |

Token decimals are defined once, in `contracts/script/utils/PriceMath.sol` (`QUOTE_DECIMALS = 2`, `STOCK_DECIMALS = 18`)
and mirrored in `bot/src/config/assets.ts`; the deploy script and the bot both refuse tokens with other decimals.
| `EquityMeshHook` | v4 hook: pool-creation allowlist, emergency pause, per-swap size limit, swap event. | No | Owner can `setPaused`, `setSwapLimit` |
| `EquityMeshRouter` | Swap entry point with **on-chain** min-out + deadline, plus owner-only liquidity. | No | Owner-only `modifyLiquidity` |

### 1.2 Inheritance and interfaces

```mermaid
classDiagram
    direction LR
    class ERC20
    class Ownable
    class ERC165
    class IHooks
    class IUnlockCallback
    class IScaledUIAmount
    class IScaledUIAmountNewUIMultiplier
    class IScaledUIAmountConversion
    class IScaledUIAmountBalances

    class MockIDR {
        +decimals() 2
        +mint(to, amount)
    }
    class MockStock8056 {
        +mint(to, amount)
        +setUIMultiplier(multiplier, effectiveAt)
        +cancelUIMultiplierUpdate()
        +uiMultiplier()
        +toUIAmount(raw)
        +balanceOfUI(account)
    }
    class MockOracle {
        +decimals
        +setPrice(answer)
        +latestRoundData()
    }
    class EquityMeshHook {
        +poolManager
        +paused
        +swapLimits(poolId)
        +setPaused(bool)
        +setSwapLimit(key, max0, max1)
        +beforeInitialize()
        +beforeSwap()
        +afterSwap()
    }
    class EquityMeshRouter {
        +poolManager
        +swapExactInputSingle(key, zeroForOne, amountIn, minOut, deadline, hookData)
        +modifyLiquidity(key, params, hookData)
        +unlockCallback(data)
    }

    ERC20 <|-- MockIDR
    Ownable <|-- MockIDR
    ERC20 <|-- MockStock8056
    ERC165 <|-- MockStock8056
    Ownable <|-- MockStock8056
    IScaledUIAmount <|.. MockStock8056
    IScaledUIAmountNewUIMultiplier <|.. MockStock8056
    IScaledUIAmountConversion <|.. MockStock8056
    IScaledUIAmountBalances <|.. MockStock8056
    Ownable <|-- MockOracle
    IHooks <|.. EquityMeshHook
    Ownable <|-- EquityMeshHook
    IUnlockCallback <|.. EquityMeshRouter
    Ownable <|-- EquityMeshRouter
```

### 1.3 EquityMeshHook: what it enforces

Uniswap v4 reads a hook's permissions from the **lowest 14 bits of its address**, so the hook is deployed through the CREATE2 factory with a mined salt (`contracts/script/utils/HookMiner.sol`). Its constructor reverts if the address doesn't match.

| Callback | Flag bit | Rule |
|---|---|---|
| `beforeInitialize` | `1 << 13` | Only the **owner** can create pools that use this hook (asset allowlist). |
| `beforeSwap` | `1 << 7` | Reverts with `SwapsPaused` while paused. **Liquidity removal is never blocked**, so LPs can always exit. |
| `afterSwap` | `1 << 6` | Reverts with `SwapExceedsLimit` if \|amount0\| or \|amount1\| exceeds the pool's per-swap cap. The check uses **actual** deltas, so it also catches exact-output swaps. Otherwise emits `EquityMeshSwap(poolId, sender, executorTag, amount0, amount1, sqrtPriceAfter, tickAfter)`. |

The hook **does not** know cross-chain prices, bridge status or total exposure. It enforces only what is verifiable inside its own pool. Everything else lives in the off-chain risk engine (see §3).

### 1.4 Swap flow (EquityMeshRouter → PoolManager → Hook)

```mermaid
sequenceDiagram
    autonumber
    actor Trader as Bot / noise trader
    participant R as EquityMeshRouter
    participant PM as PoolManager
    participant H as EquityMeshHook
    participant T as ERC-20 tokens

    Trader->>R: swapExactInputSingle(key, zeroForOne, amountIn, minOut, deadline, hookData)
    R->>R: revert if deadline passed, amount is 0, or pair uses native ETH
    R->>PM: unlock(SWAP data)
    PM->>R: unlockCallback(data)
    R->>PM: swap(key, exact-input params, hookData)
    PM->>H: beforeSwap
    Note over H: revert SwapsPaused if paused
    PM->>PM: move price, record deltas
    PM->>H: afterSwap(delta, hookData)
    Note over H: revert SwapExceedsLimit if over cap,<br/>else emit EquityMeshSwap
    PM-->>R: BalanceDelta
    R->>R: revert InsufficientOutput if output is below minOut
    R->>PM: sync(input token)
    R->>T: transferFrom(trader, PoolManager, paid)
    R->>PM: settle()
    R->>PM: take(output token, trader, received)
    PM-->>R: all deltas settled, unlock ends
    R-->>Trader: amountOut, emits SwapExecuted(poolId, trader, ...)
```

Two separate attribution events exist on purpose:

| Event | Emitted by | `trader`/`sender` field | Trust |
|---|---|---|---|
| `SwapExecuted` | Router | the real caller (`msg.sender`) | Authenticated |
| `EquityMeshSwap` | Hook | the router; the optional `executorTag` comes from `hookData` | Tag is **self-reported**: fine for analytics, not for fee attribution |

### 1.5 Liquidity flow (owner only)

```mermaid
sequenceDiagram
    autonumber
    actor Owner as Deployer / owner
    actor Other as Anyone else
    participant R as EquityMeshRouter
    participant PM as PoolManager

    Owner->>R: modifyLiquidity(key, +liquidity)
    R->>PM: unlock then modifyLiquidity
    Note over PM: position is recorded under the ROUTER's address
    R->>PM: settle tokens pulled from Owner
    Other->>R: modifyLiquidity(key, -liquidity)
    R-->>Other: revert OwnableUnauthorizedAccount
```

Why this matters: v4 keys positions by the contract that called `PoolManager`. With Uniswap's shared `PoolModifyLiquidityTest` router, **anyone** could withdraw liquidity added through it. `EquityMeshRouter` closes that by making liquidity owner-only.

### 1.6 ERC-8056 (Scaled UI Amount) on MockStock8056

```mermaid
flowchart LR
    RAW["Raw balance<br/>e.g. 100 mMTLA"] -->|"x uiMultiplier (1e18 = 1.0)"| UI["UI balance<br/>e.g. 400 after a 4-for-1 split"]
    POOL["Uniswap pools, router, bot"] -->|"always use"| RAW
    WALLET["Wallets / explorers / dashboard"] -->|"display"| UI
```

- Multiplier changes are **scheduled** (`setUIMultiplier(newMultiplier, effectiveAt)`) and can be cancelled before they take effect.
- Pools and the bot price **raw** amounts. Comparing a pool price with a real-world stock price must apply `uiMultiplier()` first, or a split looks like a fake price gap.

---

## 2. Deployment architecture

### 2.1 What `contracts/script/DeployEquityMesh.s.sol` does (per chain)

```mermaid
flowchart TD
    A["Load .env keys<br/>Chains.byId(chainId)"] --> B["Deploy MockIDR, MockStock8056 (mMTLA),<br/>MockOracle mMTLA / IDR = 700,<br/>MockOracle ETH / IDR = 50,000,000"]
    B --> C["Mine CREATE2 salt with HookMiner,<br/>deploy EquityMeshHook via factory call"]
    C --> D["Deploy EquityMeshRouter"]
    D --> E["PoolManager.initialize<br/>mMTLA / mIDR, fee 0.30%, tick spacing 60,<br/>price = oracle 700 IDR"]
    E --> F["hook.setSwapLimit<br/>500M mIDR / 700k mMTLA per swap"]
    F --> G["router.modifyLiquidity<br/>full range, 10B mIDR per side"]
    G --> H["Mint 2B mIDR + 3M mMTLA<br/>to bot and noise trader"]
    H --> I["Bot + noise trader approve router<br/>(their own keys)"]
    I --> J["Self-check (simulated only):<br/>price, liquidity, owners, approvals,<br/>bot swap via live Quoter + router"]
    J --> K["Write deployments/chainId.json<br/>(dry runs write deployments/dry-run/)"]
```

### 2.2 Live deployments ✅

Deployed 2026-12-03 (stock mMTLA at 700 IDR, quote mIDR):

| | Base Sepolia (84532) | Unichain Sepolia (1301) | Ethereum Sepolia (11155111) |
|---|---|---|---|
| MockIDR (mIDR) | `0xdba10bF39b4080Be172D5cD19983a7a034528299` | `0xdba10bF39b4080Be172D5cD19983a7a034528299` | `0x1F59085B2486aBC39E40CA68fd2bF905Ead04626` |
| MockStock8056 (mMTLA) | `0x877f54eD94CE1cc9D253792fd83D94299C079C92` | `0x877f54eD94CE1cc9D253792fd83D94299C079C92` | `0x29cd189a933cDD6D196c7bF4C540E1D2fb72B675` |
| MockOracle mMTLA / IDR | `0x88e582F5BBCC7736Cac84cc7D688d18d2F37c3f8` | `0x88e582F5BBCC7736Cac84cc7D688d18d2F37c3f8` | `0xC7177194466b814F8804f7a52fdcEaDaa5b3061B` |
| MockOracle ETH / IDR | `0xfB6419D8B3722d273B9f683463eDd3cFCe4F7222` | `0xfB6419D8B3722d273B9f683463eDd3cFCe4F7222` | `0x87F0CeE417197b69eAcfA4fCc220d099A1f753f8` |
| EquityMeshHook | `0x092CE3f4E62252b053B8eBDeA9f299234C4620C0` | `0xc94D720953aD24A216398448AEC5e2F9Cb3060C0` | `0xFF0A890d4620DCb6e168B6a547685730f0Ab60C0` |
| EquityMeshRouter | `0x364742E24a23A1FA42DD0a8059733049e734CBC7` | `0x364742E24a23A1FA42DD0a8059733049e734CBC7` | `0x811A22C255C84AfF488714EFc5443cA0436bD304` |
| Pool ID | `0x03074f0a...5b0351ad` | `0x24c2f874...af4af4cc` | `0xbba80e6f...203a543f` |
| Uniswap PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` | `0x00B036B58a818B1BC34d502D3fE730Db729e62AC` | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` |

Base and Unichain share most addresses because the deployer had the same nonce on both; Ethereum Sepolia's differ
(different nonce). Hooks differ because each is mined against its chain's PoolManager. Token order also differs:
on Ethereum Sepolia mIDR sorts first (`stockIsCurrency0 = false`), so the pool tick has the opposite sign; the bot
handles both orders. **Source of truth:** `contracts/deployments/<chainId>.json`, so bots and dashboards should read
that file instead of hard-coding addresses. The previous mUSD deployment (used for the first live trade, §3.5) is in
`contracts/deployments/archive/2026-11-musd/`.

### 2.3 Ethereum Sepolia gas (Amsterdam hardfork)

Ethereum Sepolia runs Amsterdam, which prices new state far higher than the L2s and than the `cancun` rules forge
simulates with:

| | Base Sepolia / forge estimate | Ethereum Sepolia |
|---|---|---|
| EquityMeshRouter deploy | 1.39M gas | 9.75M gas |
| 0.02 ETH to an empty wallet | 21k gas | 207k gas |
| Router swap (SmokeTest) | ~152k gas | ~272k gas |
| Full deploy script | — | ~35.6M gas |

Consequences: every Sepolia broadcast uses `--slow --skip-simulation` (gas limits from the node's `eth_estimateGas`),
the bot and noise trader are funded **before** the deploy (it sends their approvals), and the bot's risk engine
assumes 300k gas per Sepolia swap (160k on the L2s). Sepolia gas was ~10 wei at deploy time, so the cost is negligible.

---

## 3. End-to-end architecture

### 3.1 System view

```mermaid
flowchart LR
    subgraph OFF["Off-chain"]
        direction TB
        SCH["Scheduler<br/>fixed interval"] --> MON["Monitor<br/>pool prices, liquidity,<br/>hook state, oracle, balances"]
        MON --> STRAT["Strategy slot<br/>deterministic baseline now,<br/>AI agent later"]
        STRAT -->|"proposal"| RISK["Risk engine<br/>fixed policy,<br/>independent re-quote"]
        RISK -->|"approved"| EXEC["Executor<br/>fresh quote, min-out, deadline,<br/>pre-send simulation"]
        RISK -->|"rejected + reason code"| LOG["Logger<br/>logs/cycles.jsonl"]
        EXEC -->|"estimated vs actual"| LOG
        LOG --> BRK["Circuit breaker<br/>state/breaker.json"]
        BRK -.->|"open: monitor only"| SCH
        NOISE["Noise trader<br/>PriceShock.s.sol"]
    end

    API["TorontoX price API<br/>MTLA / IDR, 5m SMA"]

    subgraph BASE["Base Sepolia"]
        direction TB
        RB["EquityMeshRouter"] --> PMB["PoolManager"] --> HB["EquityMeshHook"]
        QB["V4Quoter"]
        OB["MockOracle"]
    end

    subgraph UNIC["Unichain Sepolia"]
        direction TB
        RU["EquityMeshRouter"] --> PMU["PoolManager"] --> HU["EquityMeshHook"]
        QU["V4Quoter"]
        OU["MockOracle"]
    end

    subgraph SEPO["Ethereum Sepolia"]
        direction TB
        RS["EquityMeshRouter"] --> PMS["PoolManager"] --> HS["EquityMeshHook"]
        QS["V4Quoter"]
        OS["MockOracle"]
    end

    DEP[("deployments/*.json")] -.->|"addresses"| MON
    API -.->|"reference price"| MON
    MON -.->|"read"| PMB
    MON -.->|"read"| PMU
    MON -.->|"read"| PMS
    MON -.->|"read"| OB
    MON -.->|"read"| OU
    MON -.->|"read"| OS
    RISK -.->|"re-quote"| QB
    RISK -.->|"re-quote"| QU
    RISK -.->|"re-quote"| QS
    EXEC -->|"buy leg (cheapest)"| RB
    EXEC -->|"sell leg (richest)"| RU
    EXEC -.->|"either leg"| RS
    NOISE -->|"move one pool"| RB
```

The bot compares all three pools every cycle and trades the cheapest against the richest; the third venue sits
out that cycle. The arrows above show one example route.

The off-chain bot's log format, failed-leg policy and strategy interface are specified in [`BOT_SPEC.md`](BOT_SPEC.md).

| Off-chain component | Status | Where it lives today |
|---|---|---|
| Monitor, baseline strategy, risk engine, executor, logger | 🧪 Tested | `contracts/test/fork/ForkArbBase.sol`: the full cycle runs against forks of the real testnets |
| Same components as a long-running TypeScript service (viem): monitor, `baseline-v1`, risk engine, executor (simulate, send both legs, one retry), circuit breaker, `cycles.jsonl`, scheduler | ✅ Live | `bot/` (83 unit tests); first live trade on 2026-11-30, see §3.5 |
| AI strategy agent (option A: context-aware go / wait) | 🛠️ Planned | Same strategy slot, shadow mode first; measured against the baseline on the same logs |
| Operator dashboard (Overview, Markets, Trades, Cycles, Inventory) | ✅ Built, not public yet | `dashboard/`: one Next.js app serving the read-only API (`/api/*`, see [`API.md`](API.md)) over the SQLite database the bot and indexer write, and the UI that reads it; refreshes live from `/api/events` |
| Landing page | ✅ Built, not public yet | `landing/`: static Next.js export served by nginx (Docker profile `landing`); its live panel reads bot status from the public API in the browser |
| Noise trader / price shock | ✅ Live | `contracts/script/PriceShock.s.sol` |
| Oracle refresh (heartbeat) | ✅ Live | `contracts/script/RefreshOracle.s.sol`; only needed with `PRICE_SOURCE=onchain` (forks, rehearsals), where the risk engine rejects oracles older than 1 h |
| Reference price from the TorontoX MTLA API | ✅ Live | `bot/src/price/torontox.ts`: the bot reads the API (5-minute SMA, IDR) every cycle; fails closed with `PRICE_SOURCE_ERROR`. An on-chain feeder was considered and not built: no contract reads the price |

### 3.2 One arbitrage cycle

Settlement model: the bot **holds inventory on every chain** (2B mIDR + 3M mMTLA each at deploy). It buys on the cheap chain and sells the same amount on the rich chain in the same cycle. **No bridge is in the trade loop**; a rebalance reserve (10 bps) is charged to account for moving inventory back later.

```mermaid
sequenceDiagram
    autonumber
    participant S as Scheduler
    participant M as Monitor
    participant ST as Strategy (baseline)
    participant RE as Risk engine
    participant EX as Executor
    participant A as Chain A (cheap)
    participant B as Chain B (rich)

    S->>M: trigger cycle
    M->>A: read pool price, hook paused, oracle
    M->>B: read pool price, hook paused, oracle
    Note over M: same reads on every other venue;<br/>A = cheapest, B = richest
    M->>ST: market snapshot (paused venues removed)
    ST->>A: Quoter: size search on buy leg
    ST->>B: Quoter: size search on sell leg
    ST->>RE: proposal: buy A, sell B, size, expected gross
    RE->>A: independent re-quote
    RE->>B: independent re-quote
    RE->>RE: 8 policy checks, cost model
    alt rejected
        RE-->>M: NO_ACTION / REJECTED + reason code
    else approved
        RE->>EX: approved proposal
        EX->>A: fresh quote + simulate buy leg from the bot's address
        EX->>B: fresh quote + simulate sell leg from the bot's address
        Note over EX: either simulation fails: send nothing. DRY_RUN stops here.
        par both legs at once
            EX->>A: router swap mIDR to mMTLA (min-out, deadline)
        and
            EX->>B: router swap mMTLA to mIDR (min-out, deadline)
        end
        EX-->>M: actual amounts, gas, hook events
        M->>M: estimated vs actual net profit, gap before and after
    end
```

Cross-chain legs are **not atomic**. Each leg is protected by its own on-chain min-out, but leg A can succeed while leg B fails. The bot's policy ([`BOT_SPEC.md`](BOT_SPEC.md) §3): one retry of the failed leg if the projected loss stays within `MAX_RETRY_LOSS` (80,000 mIDR), otherwise hold the inventory and open the circuit breaker. No automatic unwind; a timed-out leg is never resent.

### 3.3 Risk engine policy (fixed, set outside the strategy)

| # | Check | Reject code | Default |
|---|---|---|---|
| 1 | Reference price freshness | `ORACLE_STALE` | age ≤ 10 min (TorontoX API) or ≤ 1 h (`PRICE_SOURCE=onchain`) |
| 2 | Pool vs reference price deviation | `POOL_ORACLE_DEVIATION` | ≤ 10% |

The reference price is the TorontoX MTLA API's 5-minute SMA (IDR), read by the bot every cycle; with
`PRICE_SOURCE=onchain` it is each chain's MockOracle. If the API cannot be read the cycle trades nothing
(`PRICE_SOURCE_ERROR`).
| 3 | Max notional | `SIZE_ABOVE_MAX` | ≤ 450,000,000 mIDR (`MAX_NOTIONAL`) |
| 4 | Inventory available on both legs | `INSUFFICIENT_INVENTORY` | — |
| 5 | Venues not paused (reads hook) | `VENUE_PAUSED` | — |
| 6 | Within hook per-swap limits | `HOOK_LIMIT_EXCEEDED` | 500,000,000 mIDR / 700,000 mMTLA |
| 7 | Gross edge after LP fees | `NO_GROSS_EDGE` | > 0 |
| 8 | Net profit after gas + rebalance reserve | `NET_PROFIT_BELOW_MINIMUM` | ≥ 15,000 mIDR (`MIN_NET_PROFIT`) |

The notional cap stays below the hook's 500M per-swap limit on purpose, so check 3 rejects first with a clearer reason.

**Cost model** (all in mIDR): mid-price edge − LP fee (buy) − LP fee (sell) − price impact = **gross**; gross − gas (buy) − gas (sell) − rebalance reserve (10 bps) = **net**. Gas is valued with the ETH / IDR oracle. The fork tests use a policy gas price (0.02 gwei, 220k gas per swap); the bot uses live `gasPrice`, a per-chain gas estimate (160k per swap on the L2s, 300k on Ethereum Sepolia, see §2.3) plus the OP-stack L1 data fee (L2s only), and realized costs use the receipts.

### 3.4 Where each guardrail lives

```mermaid
flowchart LR
    subgraph ONCHAIN["Enforced on-chain (cannot be bypassed)"]
        H1["Hook: pause"]
        H2["Hook: per-swap size cap"]
        H3["Hook: owner-only pool creation"]
        R1["Router: min-out"]
        R2["Router: deadline"]
        R3["Router: owner-only liquidity"]
    end
    subgraph OFFCHAIN["Enforced off-chain (risk engine)"]
        P1["Cross-chain price gap"]
        P2["Net profit after costs"]
        P3["Oracle freshness / deviation"]
        P4["Notional and inventory limits"]
        P5["Venue status before trading"]
    end
```

Rule of thumb: anything that needs **another chain's state** is off-chain; anything verifiable **inside one pool's transaction** is on-chain.

### 3.5 First live trade (2026-11-30)

Run with the TypeScript bot on the real testnets (not a fork), on the **previous deployment** (mSTOCK / mUSD at
$100, archived in `contracts/deployments/archive/2026-11-musd/`). Amounts below are in those units; the current
deployment is mMTLA / mIDR (§2.2).

| Step | What | Result |
|---|---|---|
| 1 | `RefreshOracle.s.sol` on both chains | oracle age ~88,900 s → 0 s |
| 2 | `PriceShock.s.sol` on Base, target $102 | 1 noise swap, 9,980.40 mUSD → 98.52 mSTOCK |
| 3 | `npm run once` (DRY_RUN) | `SIMULATED (APPROVED)`, all 8 checks pass, est. net +20.47 mUSD |
| 4 | `DRY_RUN=false npm run once -- --live` | **`EXECUTED`**, both legs confirmed |
| 5 | `PriceShock.s.sol` on both chains, target $100 | pools reset to $99.9999 |

| | Buy leg: Unichain Sepolia | Sell leg: Base Sepolia |
|---|---|---|
| Swap | 3,458.20 mUSD → 34.3598 mSTOCK | 34.3598 mSTOCK → 3,482.13 mUSD |
| Tx | `0x6332d99824128fc780d36e0737b96dfbde377bd200b88be6c064ae50d4f95039` | `0xf242ca90b19d465c9c0511f952062b354b99254dd82f511894c78ba46110b981` |
| Gas used | 134,561 | 134,910 |
| `EquityMeshSwap` events (bot tag) | 1 | 1 |

| (mUSD) | Estimated | Actual |
|---|---|---|
| Gross (edge − LP fees − price impact) | +23.9366 | +23.9366 |
| Gas incl. L1 fee | −0.0050 | −0.0030 |
| Rebalance reserve | −3.4582 | −3.4582 |
| **Net** | **+20.4735** | **+20.4754** |

Fills matched the quotes to the unit (no slippage used), and the gap closed from 1.99% to 0.60% (the round-trip LP fee). Real gas per swap was ~135k vs the 220k estimate, so the bot's estimate is now 160k on the L2s (300k on Ethereum Sepolia, §2.3).

### 3.6 mIDR redeploy check (2026-12-03)

After the redeploy on three chains: `SmokeTest.s.sol` (100,000 mIDR round trip from the bot wallet) passed on all
three, at the expected 599.10 mIDR cost (two 0.30% LP fees), ~152k gas per swap on the L2s and ~272k on Ethereum
Sepolia. `npm run bot:snapshot` read all three venues at 700.00 mIDR, and a dry-run cycle returned `NO_ACTION`
(`NO_GROSS_EDGE`). In the local-fork rehearsal before that, a +2% shock on the Sepolia pool produced an approved
route buy Base Sepolia → sell Sepolia, 34,585,387.58 mIDR in, estimated net +188,640.27 mIDR.

---

## 4. Verification summary

| Suite | Tests | Network |
|---|---|---|
| `MockIDR.t.sol`, `MockOracle.t.sol` | 8 | none |
| `MockStock8056.t.sol` (incl. ERC-165 IDs vs spec, fuzz) | 16 | none |
| `EquityMeshHook.t.sol` (local PoolManager) | 14 | none |
| `EquityMeshRouter.t.sol` (local PoolManager + hook) | 10 | none |
| `fork/CrossChainArb.fork.t.sol`: profit / net-loss / no-profit / paused venue | 4 | forks of live testnets |
| `bot/test/*.test.ts` (vitest): math, config (incl. old-key / old-deployment / decimals rejection), monitor, strategy (incl. three venues), risk (incl. per-chain gas), executor with fake chains (dry run, stale, simulation failure, retry, partial, timeout), breaker (v1 refusal), log format | 83 | none |
| Bot on anvil forks: LIVE loop, crash recovery, executed trade then `NO_ACTION` ticks; three-chain rehearsal of the mIDR deploy (§3.6) | manual | anvil forks |
| Bot on the real testnets: first live trade (§3.5), mIDR redeploy check (§3.6) | manual | Base Sepolia, Unichain Sepolia, Ethereum Sepolia |

Fork scenario outcomes on Base Sepolia + Unichain Sepolia forks (deterministic baseline, 10B mIDR full-range pools, oracle 700 IDR):

| Scenario | Base / Unichain vs oracle | Gap | Outcome | Gross → Net |
|---|---|---|---|---|
| 1 Profit (686 / 714 IDR) | −2.00% / +2.00% | 4.08% | Executed 84,383,854.84 mIDR, gap closes to 0.60% | +1,446,646 → **+1,361,878 mIDR** |
| 2 Gross profit, net loss | −0.40% / +0.35% | 0.75% | Rejected `NET_PROFIT_BELOW_MINIMUM` | +2,790.08 → **−1,384.64 mIDR** (est.) |
| 3 No profit | −0.20% / +0.20% | 0.40% | No action `NO_GROSS_EDGE` | negative at any size |
| 4 Venue paused by hook | −2.00% / +2.00%, Unichain paused | — | No action `INSUFFICIENT_ACTIVE_VENUES` | — |

The gap after scenario 1 settles at 0.60%, exactly the round-trip LP fee: arbitrage stops where it stops paying.

---

## 5. Known limitations and open items

- **Not atomic across chains.** One leg can fill while the other fails. The bot simulates both legs before sending, retries a failed leg once within a loss limit, and otherwise opens the circuit breaker for a human; it does not unwind automatically.
- **Reference price is off-chain.** The bot reads the TorontoX MTLA API directly; it is not posted on-chain, because no contract uses it. If a contract ever needs it (e.g. hook price bands), a feeder posting it to `MockOracle` would be needed. While the API is down the bot trades nothing. The ETH / IDR oracle stays a placeholder (50,000,000) because the API has no ETH pair.
- **Pools do not follow the real price.** If MTLA moves more than 10% from the pools (700 IDR at deploy), every trade is rejected with `POOL_ORACLE_DEVIATION` until the pools are moved (`PriceShock.s.sol`; an automatic "follow" mode is an open idea).
- **Inventory model.** Rebalancing inventory between chains is modelled as a 10 bps reserve, not executed. A bridge (e.g. LayerZero OFT) was considered and deferred.
- **Mock assets and oracle.** mMTLA and mIDR are mocks (mIDR follows IDRX's 2 decimals). The prices are set by the owner. No real tokenized stock or issuer is integrated.
- **Executor tag is self-reported** (`hookData`). Use the router's `SwapExecuted.trader` for anything that must be trusted.
- **Policy gas prices in the fork tests.** The fork-test risk engine uses an assumed 0.02 gwei on both L2s and ignores the OP-stack L1 data fee. The TypeScript bot uses live gas plus the L1 fee.
- **Three venues, one route per cycle.** The bot trades only the cheapest against the richest pool each cycle; pausing one venue leaves the other two trading; arbitrage halts only when fewer than two venues are active (scenario 4). The fork tests cover the two L2s only.
- **Ethereum Sepolia is slow and state-expensive.** 12 s blocks (vs ~2 s on the L2s) widen the window in which only one leg has filled; Amsterdam gas pricing needs `--slow --skip-simulation` for scripts (§2.3).
