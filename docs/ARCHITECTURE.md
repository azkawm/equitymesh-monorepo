# EquityMesh: Architecture

EquityMesh arbitrages **tokenized US stocks** (NVDA, AAPL, ZM, MSFT) quoted in **mUSDT** across Uniswap v4 pools
on three testnets. A custom v4 hook and router guard the pools. An off-chain bot compares each pool with a
reference price from the team price feed and trades the gap when it pays after every cost.

> **Core principle:** a strategy proposes, deterministic risk controls validate, and an executor performs approved actions.
> The strategy slot runs a **deterministic baseline (`baseline-v1`, no AI)**. An AI strategy is planned for the same
> slot and will be measured against this baseline.

**Status legend** used throughout:

| Tag | Meaning |
|---|---|
| ✅ **Live** | Deployed / running on the testnets (Base Sepolia, Unichain Sepolia, Ethereum Sepolia) or on the server, verified with real transactions or requests |
| **Tested** | Implemented and covered by unit or fork tests, not a separate deployed service |
| **Built** | Code is complete and tested, not deployed yet |
| **Planned** | Designed, not built yet |

---

## 1. Contract architecture

### 1.1 Components

```mermaid
flowchart TB
    subgraph EM["EquityMesh contracts (this repo, one set per chain)"]
        USDT["MockUSDT (mUSDT)<br/>ERC-20, 6 decimals"]
        STK["MockStock8056 x4<br/>mNVDA, mAAPL, mZM, mMSFT<br/>ERC-20 + ERC-8056, 18 decimals"]
        ORA["MockOracle x5<br/>one per stock (USD) + ETH / USD<br/>Chainlink-style reads"]
        HOOK["EquityMeshHook<br/>Uniswap v4 hook, shared by all pools"]
        ROUTER["EquityMeshRouter<br/>swaps + owner-only liquidity"]
    end

    subgraph UNI["Uniswap v4 (pre-deployed by Uniswap)"]
        PM["PoolManager<br/>singleton, holds all pool state<br/>4 hooked stock / mUSDT pools"]
        Q["V4Quoter"]
        SV["StateView"]
    end

    PO["PriceOracle<br/>team price feed contract<br/>8 decimals, maxPriceAge 3600 s"]
    F["CREATE2 factory<br/>0x4e59...956C"]
    OWNER(["Deployer / owner EOA"])
    TRADER(["Bot / noise-trader EOA"])
    FEED(["Price feed service"])

    TRADER -->|"swapExactInputSingle"| ROUTER
    OWNER -->|"modifyLiquidity (onlyOwner)"| ROUTER
    ROUTER -->|"unlock, swap, modifyLiquidity, settle, take"| PM
    PM -->|"beforeInitialize, beforeSwap, afterSwap"| HOOK
    PM ---|"pool currencies"| USDT
    PM ---|"pool currencies"| STK
    OWNER -->|"setPaused, setSwapLimit"| HOOK
    OWNER -->|"setPrice"| ORA
    OWNER -->|"mint, setUIMultiplier"| STK
    OWNER -->|"mint"| USDT
    FEED -->|"push prices (updater: deployer wallet)"| PO
    F -.->|"deploys at flag-encoded address"| HOOK
    TRADER -.->|"quote before trading"| Q
    Q -.->|"simulated swap"| PM
    TRADER -.->|"read price / liquidity"| SV
    TRADER -.->|"read ETH / USD for gas costs"| ORA
```

| Contract | Role | Upgradeable | Admin |
|---|---|---|---|
| `MockUSDT` | Quote asset: Mock USDT (mUSDT), **6 decimals** like USDT. Testnet only. One per chain, shared by every pool. | No | Owner can `mint` |
| `MockStock8056` | Synthetic tokenized stock, **18 decimals**, deployed as `m<TICKER>` (mNVDA, mAAPL, mZM, mMSFT). Implements **ERC-8056**: a display-only UI multiplier for corporate actions such as splits. Raw balances (what pools use) never change. | No | Owner can `mint`, `setUIMultiplier`, `cancelUIMultiplierUpdate` |
| `ScaledUIMultiplier` | Abstract ERC-8056 multiplier logic shared by `MockStock8056` and `StockUIMultiplier`. | — | — |
| `StockUIMultiplier` | ERC-8056 companion for a stock token that cannot carry the extension itself (a Hedera HTS token). Same rules as `MockStock8056`. Used only by the Hedera venue (§2.5). | No | Owner can `setUIMultiplier`, `cancelUIMultiplierUpdate` |
| `MockOracle` | Reference price (`latestRoundData`, 8 decimals, USD). One per stock (`m<TICKER> / USD`, the starting price) and one `ETH / USD` (gas costing, placeholder 3,000). | No | Owner can `setPrice` |
| `EquityMeshHook` | v4 hook: pool-creation allowlist, emergency pause, per-swap size limit per pool, swap event. | No | Owner can `setPaused`, `setSwapLimit` |
| `EquityMeshRouter` | Swap entry point with **on-chain** min-out + deadline, plus owner-only liquidity. | No | Owner-only `modifyLiquidity` |
| `PriceOracle` | Not in this repo: the team price feed's contract ([hafidabid/mock-oracle-multichain](https://github.com/hafidabid/mock-oracle-multichain)), one per chain, listed in `feed/oracles.json`. No EquityMesh contract reads it; the indexer records its updates. | — | Deployer (admin, asset manager, updater the feed uses); bot wallet (original updater, still enabled) |

Token decimals are defined once, in `contracts/script/utils/PriceMath.sol` (`QUOTE_DECIMALS = 6`,
`STOCK_DECIMALS = 18`, `PRICE_DECIMALS = 8`) and mirrored in `bot/src/config/assets.ts`. The deploy script and
the bot both refuse tokens with other decimals.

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

    class MockUSDT {
        +decimals() 6
        +mint(to, amount)
    }
    class ScaledUIMultiplier {
        <<abstract>>
        +uiMultiplier()
        +newUIMultiplier()
        +effectiveAt()
        +toUIAmount(raw)
        +fromUIAmount(ui)
    }
    class MockStock8056 {
        +mint(to, amount)
        +setUIMultiplier(multiplier, effectiveAt)
        +cancelUIMultiplierUpdate()
        +balanceOfUI(account)
        +totalSupplyUI()
    }
    class StockUIMultiplier {
        +token
        +setUIMultiplier(multiplier, effectiveAt)
        +cancelUIMultiplierUpdate()
        +balanceOfUI(account)
        +totalSupplyUI()
    }
    class MockOracle {
        +decimals
        +description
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

    ERC20 <|-- MockUSDT
    Ownable <|-- MockUSDT
    IScaledUIAmount <|.. ScaledUIMultiplier
    IScaledUIAmountNewUIMultiplier <|.. ScaledUIMultiplier
    IScaledUIAmountConversion <|.. ScaledUIMultiplier
    ERC20 <|-- MockStock8056
    ERC165 <|-- MockStock8056
    Ownable <|-- MockStock8056
    ScaledUIMultiplier <|-- MockStock8056
    IScaledUIAmountBalances <|.. MockStock8056
    ERC165 <|-- StockUIMultiplier
    Ownable <|-- StockUIMultiplier
    ScaledUIMultiplier <|-- StockUIMultiplier
    IScaledUIAmountBalances <|.. StockUIMultiplier
    Ownable <|-- MockOracle
    IHooks <|.. EquityMeshHook
    Ownable <|-- EquityMeshHook
    IUnlockCallback <|.. EquityMeshRouter
    Ownable <|-- EquityMeshRouter
```

### 1.3 EquityMeshHook: what it enforces

Uniswap v4 reads a hook's permissions from the **lowest 14 bits of its address**, so the hook is deployed through the
CREATE2 factory with a mined salt (`contracts/script/utils/HookMiner.sol`). Its constructor reverts if the address
doesn't match. One hook per chain serves all four stock pools.

| Callback | Flag bit | Rule |
|---|---|---|
| `beforeInitialize` | `1 << 13` | Only the **owner** can create pools that use this hook (asset allowlist). Emits `PoolRegistered`. |
| `beforeSwap` | `1 << 7` | Reverts with `SwapsPaused` while paused. The pause covers every pool on the chain. **Liquidity removal is never blocked**, so LPs can always exit. |
| `afterSwap` | `1 << 6` | Reverts with `SwapExceedsLimit` if \|amount0\| or \|amount1\| exceeds the pool's per-swap cap. The check uses **actual** deltas, so it also catches exact-output swaps. Otherwise emits `EquityMeshSwap(poolId, sender, executorTag, amount0, amount1, sqrtPriceAfter, tickAfter)`. |

The hook **does not** know cross-chain prices, bridge status or total exposure. It enforces only what is verifiable
inside its own pool. Everything else lives in the off-chain risk engine (see §3).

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

The bot tags its swaps `equitymesh-baseline-bot`; `PriceShock.s.sol` tags its swaps `equitymesh-noise-trader`.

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

Why this matters: v4 keys positions by the contract that called `PoolManager`. With Uniswap's shared
`PoolModifyLiquidityTest` router, **anyone** could withdraw liquidity added through it. `EquityMeshRouter` closes that
by making liquidity owner-only.

### 1.6 ERC-8056 (Scaled UI Amount) on MockStock8056

```mermaid
flowchart LR
    RAW["Raw balance<br/>e.g. 100 mNVDA"] -->|"x uiMultiplier (1e18 = 1.0)"| UI["UI balance<br/>e.g. 400 after a 4-for-1 split"]
    POOL["Uniswap pools, router, bot"] -->|"always use"| RAW
    WALLET["Wallets / explorers / dashboard"] -->|"display"| UI
```

- Multiplier changes are **scheduled** (`setUIMultiplier(newMultiplier, effectiveAt)`) and can be cancelled before
  they take effect. A new schedule replaces a pending one.
- Pools and the bot price **raw** amounts. The bot reads `uiMultiplier()` and any pending update for every stock each
  cycle and logs them. All deployed stocks are at 1.0. A pool price must be compared with a real-world price only after
  applying the multiplier, or a split looks like a price gap (see §6).

---

## 2. Deployment architecture

### 2.1 What `contracts/script/DeployEquityMesh.s.sol` does (per chain)

```mermaid
flowchart TD
    A["Load .env keys, Chains.byId(chainId),<br/>STOCKS=NVDA,AAPL,ZM,MSFT + PRICE_ticker"] --> B["Deploy MockUSDT (mUSDT),<br/>MockOracle ETH / USD = 3,000"]
    B --> C["Mine CREATE2 salt with HookMiner,<br/>deploy EquityMeshHook via factory call"]
    C --> D["Deploy EquityMeshRouter;<br/>bot + noise trader approve mUSDT"]
    D --> E["Per stock: MockStock8056 m-ticker,<br/>MockOracle ticker / USD = PRICE_ticker"]
    E --> F["PoolManager.initialize<br/>stock / mUSDT, fee 0.30%, tick spacing 60,<br/>price = starting price"]
    F --> G["hook.setSwapLimit<br/>25,000 mUSDT / USD 27,500 of stock per swap"]
    G --> H["router.modifyLiquidity<br/>full range, USD 500,000 per side"]
    H --> I["Mint 100,000 mUSDT + USD 100,000 of the stock<br/>to bot and noise trader; their approvals"]
    I --> J["Self-check per stock (simulated only):<br/>price, liquidity, owners, approvals,<br/>bot swap via live Quoter + router"]
    J --> K["Write deployments/chainId.json<br/>(dry runs write deployments/dry-run/)"]
```

`AddStock.s.sol` runs the per-stock steps (E to J) against an existing deployment: same env vars, the shared mUSDT,
hook and router are reused, existing pools are not touched. The stock-side swap limit is the 25,000 mUSDT cap at the
starting price plus 10%, so the stock leg of a maximum-size trade fits.

**Source of truth:** `contracts/deployments/<chainId>.json` (`schemaVersion` 3: shared contracts at the top level,
one entry per ticker under `stocks`). Code reads it through `packages/core/src/deployments.ts`; never hard-code
addresses.

### 2.2 Live deployments ✅

Deployed 2026-12-04 (UTC+7) with `STOCKS=NVDA,AAPL,ZM,MSFT` at starting prices 180, 240, 80 and 410 USD.

Shared contracts:

| | Base Sepolia (84532) | Unichain Sepolia (1301) | Ethereum Sepolia (11155111) |
|---|---|---|---|
| MockUSDT (mUSDT) | `0xe156b728dFFbA692f9f9E75D70643BdBBAb977AF` | `0xcF4ebD161480c0d74f01D3b8360e21d0aFf5f918` | `0xED78656e94Fa79deAe397D03244b024D8D659b21` |
| EquityMeshHook | `0x46e038d6dED316013FBdedcEf9DFaa483bd5A0c0` | `0x305862529689537E7cC5704Ba5Ee039ac1Ab20C0` | `0xA4D4Bb0B58918369A9B478cD74046e60A3CD60C0` |
| EquityMeshRouter | `0x77dfe6e97C566d5866E625dc91521E86cFDb85aB` | `0xbdD093829336015415BF81d2E6f83c20971a7250` | `0xD41707335902eb9a3BfbC9Fee1621DF36e3310b9` |
| MockOracle ETH / USD | `0xbdD093829336015415BF81d2E6f83c20971a7250` | `0x4aeda184Dfc2459faAefAd6C8ab0e48e779f832C` | `0xFb3eF7229165D96c18eDA3e3E4D0895E7E3f87D9` |
| PriceOracle (feed) | `0xD6ABE547823c57FCCAe11C11dcb0E1F6e080ae3A` | `0xe18602490813d45D2F88860968B910B236D06564` | `0x22556c41c0e55d719312586ed94b1b337cbe0fae` |
| Uniswap PoolManager | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` | `0x00B036B58a818B1BC34d502D3fE730Db729e62AC` | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` |

Stock tokens (pool IDs, stock oracles and token order are in the JSON files):

| Stock | Base Sepolia | Unichain Sepolia | Ethereum Sepolia |
|---|---|---|---|
| mNVDA | `0x37eC248BE66e45181D1Fe7e51B09fe1e4750737c` | `0x77dfe6e97C566d5866E625dc91521E86cFDb85aB` | `0x353194D3C00806500b7DfE920ae430222dCC6457` |
| mAAPL | `0x058B5932c62753A62212B29C9839D135fd9b093F` | `0x1907c7625B9a1F94640659111b81000d8895A2db` | `0xF660b18329e05971c5622885355c528EDe1A34e1` |
| mZM | `0x990Fc495E6631859040749F443d7D521f4a44674` | `0xAb3645D29d67b35D2aA2F42470EDA0dA835D2893` | `0xB5eFe1885a9dab51331FAd57f734437f64EBbd77` |
| mMSFT | `0x5B5756249A3B8BaF60Ea76ab4b2BEe3f7FBC817d` | `0x6e60Dcf476F61F807cE3B58a16Ac460D1C82D133` | `0xfb409079b11a7F3220aaF6667DfD950B327CDefa` |

Some addresses repeat across chains (e.g. the Unichain router and the Base ETH oracle) because a contract address
depends only on the deployer and its nonce; they are different contracts. Hooks differ because each is mined against its
chain's PoolManager. Token order also differs: on Ethereum Sepolia mUSDT sorts before mAAPL and mMSFT
(`stockIsCurrency0 = false`), so those pool ticks have the opposite sign. The bot handles both orders.

Each bot wallet holds, per chain, 400,000 mUSDT (100,000 per stock added) and USD 100,000 worth of each stock
(555.56 mNVDA, 416.67 mAAPL, 1,250 mZM, 243.90 mMSFT) at deploy time.

### 2.3 Ethereum Sepolia gas (Amsterdam hardfork)

Ethereum Sepolia runs Amsterdam, which prices new state far higher than the L2s and than the `cancun` rules forge
simulates with. From the deploy broadcasts (63 transactions per chain):

| | Base Sepolia | Ethereum Sepolia |
|---|---|---|
| EquityMeshRouter deploy | 1.39M gas | 9.68M gas |
| Full deploy script (4 stocks) | 12.56M gas | 68.28M gas |

Consequences: every Sepolia broadcast uses `--slow --skip-simulation` (gas limits from the node's
`eth_estimateGas`), and the bot's risk engine assumes 300k gas per Sepolia swap and 160k on the L2s
(`bot/src/config/chains.ts`). The live trade's L2 swaps used ~152k gas each (§3.5).

### 2.4 Price feed and PriceOracle ✅

`feed/` runs the team price feed ([hafidabid/mock-oracle-multichain](https://github.com/hafidabid/mock-oracle-multichain),
pinned commit) with EquityMesh's settings and wallets. It does not copy that repo. Details: [`feed/README.md`](../feed/README.md).

| What | Value |
|---|---|
| Price source | `simulation`: prices start at each stock's Base Sepolia MockOracle price (the pools' starting prices) and move only when changed in the feed's admin UI or with random movement switched on. Twelve Data / Finnhub are supported but not used. |
| HTTP API (what the bot reads) | `GET /api/v1/prices/symbol/NASDAQ/<TICKER>`, USD with 8 decimals; format `equity-oracle` ([`PRICE_API.md`](PRICE_API.md)). Polled from the source every 30 s. |
| On-chain push | to the `PriceOracle` on each chain (`feed/oracles.json`): at least every 10 min (heartbeat) or on a 50 bps move |
| Contract staleness | PriceOracle `maxPriceAge` 3600 s |
| Wallets | deployer = admin, asset manager and **updater** (pushes prices; `FEED_UPDATER`, default `deployer`) |
| CLI | `feed:plan` (read-only), `feed:deploy`, `feed:seed` (tickers, chains, token addresses from the deployment JSONs), `feed:start` |

Only one feed may run at a time: it signs with the deployer wallet, and a second pusher would collide on nonces. The
server's feed is the only pusher; a local bot points at the public price API instead.

### 2.5 Hedera testnet (SaucerSwap V2) ✅

Hedera (chain 296) is the fourth venue. There is no Uniswap v4 on Hedera, so the stock trades in a SaucerSwap V2 pool
(a Uniswap v3 fork) without our hook. Details: [`hedera/README.md`](../hedera/README.md).

| Piece | Hedera | EVM testnets |
|---|---|---|
| Quote token | HTS `mUSDT`, 6 decimals | `MockUSDT`, 6 decimals |
| Stock token | HTS `mNVDA`, **8 decimals** | `MockStock8056`, 18 decimals |
| ERC-8056 multiplier | `StockUIMultiplier` companion contract | built into `MockStock8056` |
| Pool | SaucerSwap V2, 0.30% fee tier, full range | Uniswap v4 + `EquityMeshHook` |
| Pause / per-swap limits | `venueLimits` in `deployments/296.json`, enforced by the bot | the hook |
| Oracles | `MockOracle` NVDA / USD + HBAR / USD | `MockOracle` stock / USD + ETH / USD |

- `hedera/` is a standalone package (own lockfile, not a workspace) with a resumable deploy script.
- The bot adds Hedera to the NVDA market only when `contracts/deployments/296.json` exists
  (`bot/src/chain/saucer.ts`). It converts stock amounts between 8 and 18 decimals at that boundary, so the rest of
  the bot uses 18-decimal units on every venue. It assumes 400k gas per Hedera swap.
- **Deployed 2026-12-06** (about 325 HBAR): deployer `0.0.11757587`, bot `0.0.11757645`, noise trader `0.0.11757647`,
  mUSDT `0.0.11757654`, mNVDA `0.0.11757656`, pool `0x024f7dF81b2E0fee0E0a04779a030742E29fa591` with 500,000 mUSDT +
  2,777.78 mNVDA full range at 180 USD. Addresses: `contracts/deployments/296.json`.
- Quotes do not use SaucerSwap's QuoterV2: on Hedera a contract must be associated with a token to receive it, and
  the quoter is not associated with ours. The bot simulates the router swap from its own account instead (a read-only
  call along the exact path of the real trade).
- First dry run with Hedera (2026-12-06): NVDA gap 1.51%, buy Unichain Sepolia → sell Hedera, 1,127.90 mUSDT,
  estimated net +3.96 mUSDT, all 8 risk checks passed, both legs simulated.

### 2.6 Operations scripts (`contracts/script`)

| Script | What | Signs with |
|---|---|---|
| `DeployEquityMesh.s.sol` | Full stack on one chain (§2.1) | deployer, bot, noise trader (approvals) |
| `AddStock.s.sol` | Add stocks to an existing deployment | deployer, bot, noise trader |
| `PriceShock.s.sol` | Noise trader: moves one pool (`STOCK=`) to a target price (`SHOCK_TARGET=`, default oracle +2%), split to fit the hook limit. The oracle is not changed. | noise trader |
| `SmokeTest.s.sol` | Post-deploy check: bot buys a stock with 1,000 mUSDT and sells it back | bot |
| `SetPaused.s.sol` | Pause / resume swaps on a chain's hook (all its pools) | deployer |
| `RefreshOracle.s.sol` | Re-post or set the MockOracle prices (only needed with `PRICE_SOURCE=onchain`) | deployer |
| `Disburse.s.sol` | Top up the bot and noise-trader wallets with native ETH | deployer |
| `CheckBalances.s.sol` | Read-only: native balances of every project wallet on every chain | none |

Every script simulates by default and sends only with `--broadcast`. Testnet transactions need the owner's OK.

---

## 3. End-to-end architecture

### 3.1 System view

```mermaid
flowchart LR
    subgraph SRV["Backend: Docker Compose on one server"]
        direction TB
        FEED["feed<br/>team price feed<br/>simulated NASDAQ prices"]
        BOT["bot<br/>monitor, strategy, risk,<br/>executor, circuit breaker<br/>DRY_RUN"]
        IDX["indexer<br/>event logs"]
        DB[("SQLite<br/>data/equitymesh.db")]
        API["api<br/>Next.js dashboard +<br/>read-only JSON API"]
    end

    subgraph CH["Each testnet: Base Sepolia, Unichain Sepolia, Ethereum Sepolia"]
        direction TB
        R["EquityMeshRouter"] --> PM["PoolManager<br/>4 stock / mUSDT pools"] --> H["EquityMeshHook"]
        QS["V4Quoter + StateView"]
        MO["MockOracle<br/>ETH / USD, stock / USD"]
        PO["PriceOracle"]
    end

    DEP[("contracts/deployments/*.json<br/>feed/oracles.json")]
    NGINX["nginx (host)<br/>api-equitymesh.projectdeadwood.my.id"]
    NOISE["Noise trader<br/>PriceShock.s.sol"]
    USER(["Browser / client"])

    FEED -->|"push: 10 min heartbeat or 50 bps move"| PO
    FEED -->|"GET /api/v1/prices/symbol/NASDAQ/ticker"| BOT
    DEP -.->|"addresses"| BOT
    DEP -.->|"addresses"| IDX
    BOT -.->|"read pools, hook, balances, gas"| QS
    BOT -.->|"ETH / USD"| MO
    BOT -->|"two swaps per trade (LIVE only)"| R
    BOT -->|"one record per cycle"| DB
    IDX -.->|"getLogs: hook, router,<br/>PoolManager, oracles"| CH
    IDX --> DB
    DB --> API
    API --> NGINX
    FEED -->|"/api/v1/prices only"| NGINX
    NGINX --> USER
    NOISE -->|"move one pool"| R
```

The bot reads every stock's market on all three chains each cycle, trades the cheapest venue against the richest
for at most one stock, and leaves the third venue out of that trade. It writes one record per cycle to SQLite
(`packages/db`) and to `bot/logs/cycles.jsonl`. The indexer writes swaps, pool, liquidity, admin and oracle events
to the same database. The API only reads it.

The bot's log format, failed-leg policy and strategy interface are specified in [`BOT_SPEC.md`](BOT_SPEC.md); the
API in [`API.md`](API.md).

| Component | Status | Where it lives |
|---|---|---|
| Contracts (hook, router, mocks) on three testnets | ✅ Live | `contracts/src`, `contracts/deployments/*.json` |
| Price feed + PriceOracle per chain | ✅ Live | `feed/`, `feed/oracles.json` |
| Bot: monitor, `baseline-v1`, risk engine, executor (simulate, send both legs, one retry), circuit breaker, US market hours, SQLite + `cycles.jsonl` | ✅ Live | `bot/`; DRY_RUN on the server, one LIVE trade on 2026-12-04 (§3.5) |
| Same cycle as Solidity, against forks of the real testnets | Tested | `contracts/test/fork/ForkArbBase.sol` (§5) |
| Indexer → SQLite | ✅ Live | `indexer/`, `packages/db` |
| Read-only JSON API + operator UI (markets, cycles, trades, inventory) | ✅ Live | `dashboard/` (`dashboard/app/api/*`), [`API.md`](API.md) |
| Landing page | ✅ Live | `landing/` (static export, `landing` Compose profile) |
| Noise trader / price shock | ✅ Live | `contracts/script/PriceShock.s.sol` |
| Hedera venue (SaucerSwap V2) | Built | `hedera/`, `bot/src/chain/saucer.ts` (§2.5) |
| AI strategy agent (context-aware go / wait) | Planned | Same strategy slot, shadow mode first; measured against the baseline on the same logs |

### 3.2 One arbitrage cycle

Settlement model: the bot **holds inventory on every chain** (mUSDT and every stock). It buys on the cheap chain and
sells the same amount on the rich chain in the same cycle. **No bridge is in the trade loop**; a rebalance reserve
(10 bps of the trade) is charged to account for moving inventory back later.

A cycle runs every 15 s (`CYCLE_INTERVAL_SEC`):

```mermaid
sequenceDiagram
    autonumber
    participant S as Scheduler
    participant M as Monitor
    participant P as Price API (feed)
    participant ST as Strategy (baseline-v1)
    participant RE as Risk engine
    participant EX as Executor
    participant A as Chain A (cheap)
    participant B as Chain B (rich)

    S->>M: trigger cycle
    par every stock, in parallel
        M->>P: GET price per ticker
        M->>A: multicall: pool, hook, oracles, ERC-8056, balances, gas
        M->>B: same reads on every venue
    end
    Note over M: circuit breaker open: stop (HALTED)<br/>MARKET_HOURS=enforce and NYSE closed: stop
    loop every stock
        M->>ST: market snapshot (paused venues removed)
        Note over ST: A = cheapest, B = richest<br/>ternary search on a local swap model
        ST->>A: Quoter: confirm buy leg
        ST->>B: Quoter: confirm sell leg
        ST->>RE: proposal: buy A, sell B, size, expected gross
        RE->>A: independent re-quote + fresh hook state
        RE->>B: independent re-quote + fresh hook state
        RE->>RE: 8 policy checks, cost model
    end
    Note over RE: pick the approved stock with the best<br/>estimated net; none: NO_ACTION / REJECTED
    RE->>EX: approved proposal (at most one per cycle)
    EX->>A: fresh quote + simulate buy leg from the bot's address
    EX->>B: fresh quote + simulate sell leg from the bot's address
    Note over EX: either simulation fails: send nothing. DRY_RUN stops here (SIMULATED).
    par both legs at once
        EX->>A: router swap mUSDT to stock (min-out, deadline)
    and
        EX->>B: router swap stock to mUSDT (min-out, deadline)
    end
    EX-->>M: receipts, gas, hook events
    M->>A: re-read traded market
    M->>M: estimated vs actual net, gap before and after
```

Cross-chain legs are **not atomic**. Each leg is protected by its own on-chain min-out (quote − 0.50%) and deadline
(120 s), but leg A can succeed while leg B fails. The bot's policy ([`BOT_SPEC.md`](BOT_SPEC.md) §3): one retry of the
failed leg if the projected loss stays within `MAX_RETRY_LOSS` (5 mUSDT), otherwise hold the inventory and open the
circuit breaker. No automatic unwind; a timed-out leg is never resent.

Cycle outcomes and the codes that come with them:

| Outcome | Reason codes |
|---|---|
| `NO_ACTION` | `NO_GROSS_EDGE`, `INSUFFICIENT_ACTIVE_VENUES`, `MARKET_CLOSED`, `NO_OPPORTUNITY` (stocks differ) |
| `REJECTED` | first failing risk check (§3.3), for the stock with the largest quoted gross |
| `SIMULATED` | `APPROVED` (DRY_RUN: both legs simulated, nothing sent) |
| `EXECUTED` | `APPROVED` (both legs confirmed, possibly after one retry) |
| `STALE` / `SKIPPED` | `APPROVAL_STALE` (approval older than 15 s) / `TX_IN_FLIGHT` |
| `PARTIAL` / `FAILED` | `LEG_FAILED` / `LEG_SIMULATION_FAILED`, `BOTH_LEGS_FAILED`, `EXECUTION_ERROR`, `PRICE_SOURCE_ERROR`, `RPC_ERROR`, `STRATEGY_ERROR`, `RISK_ERROR` |
| `HALTED` | `CIRCUIT_BREAKER_OPEN`, `LEG_TIMEOUT_UNRESOLVED` |

The circuit breaker (`bot/state/breaker.json`) opens on an unresolved partial fill, a leg timeout, 3 consecutive
execution failures, a realized loss above 25 mUSDT in 24 h, or low inventory (below 10,000 mUSDT, or below USD 10,000
of any stock, on any chain). RPC, price, strategy and risk errors do not count. Only an operator closes it (`--resume`).

### 3.3 Risk engine policy (fixed, set outside the strategy)

Defaults from `bot/src/config/env.ts`; amounts in mUSDT. The first failing check is the reject code. The only value
that can move at run time is the minimum net profit, and only upwards, per stock, through the control API
([CONTROL_API.md](CONTROL_API.md)).

| # | Check | Reject code | Default |
|---|---|---|---|
| 1 | Reference price freshness | `ORACLE_STALE` | age ≤ 600 s (price API, `MAX_API_PRICE_AGE_SEC`) or ≤ 3600 s (`PRICE_SOURCE=onchain`) |
| 2 | Pool vs reference price deviation, both venues | `POOL_ORACLE_DEVIATION` | ≤ 10% (`MAX_POOL_ORACLE_DEVIATION_BPS`) |
| 3 | Max notional | `SIZE_ABOVE_MAX` | ≤ 20,000 mUSDT (`MAX_NOTIONAL`) |
| 4 | Inventory: mUSDT on the buy chain, stock on the sell chain, ETH for 3× the estimated swap fee on each | `INSUFFICIENT_INVENTORY` | — |
| 5 | Venues not paused (fresh hook read) | `VENUE_PAUSED` | — |
| 6 | Within hook per-swap limits, both legs | `HOOK_LIMIT_EXCEEDED` | 25,000 mUSDT / USD 27,500 of stock at the starting price |
| 7 | Gross edge after LP fees | `NO_GROSS_EDGE` | > 0 |
| 8 | Net profit after gas + rebalance reserve | `NET_PROFIT_BELOW_MINIMUM` | ≥ 1 mUSDT (`MIN_NET_PROFIT`) |

The reference price is the feed's HTTP API (`PRICE_SOURCE=api`, format `equity-oracle`), read once per ticker per
cycle. With `PRICE_SOURCE=onchain` it is each chain's stock MockOracle. If the API cannot be read for a stock, that
stock trades nothing that cycle (`PRICE_SOURCE_ERROR`).

The notional cap stays below the hook's 25,000 mUSDT per-swap limit on purpose, so check 3 rejects first with a clearer
reason.

**Cost model** (`bot/src/math/costs.ts`, all in mUSDT): mid-price edge − LP fee (buy) − LP fee (sell) − price impact =
**gross**; gross − gas (buy) − gas (sell) − rebalance reserve (10 bps) = **net**. Price impact is the residual, so the
identity always holds. Gas is valued with each chain's ETH / USD MockOracle (3,000). The bot uses live `gasPrice`, a
per-chain gas estimate (160k per swap on the L2s, 300k on Ethereum Sepolia) plus the OP-stack L1 data fee (L2s only);
realized costs use the receipts. The fork tests use a policy gas price (0.02 gwei, 220k gas per swap).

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
    subgraph OFFCHAIN["Enforced off-chain (bot)"]
        P1["Cross-chain price gap"]
        P2["Net profit after costs"]
        P3["Reference price freshness / deviation"]
        P4["Notional and inventory limits"]
        P5["Venue status before trading"]
        P6["US market hours"]
        P7["Circuit breaker"]
    end
```

Rule of thumb: anything that needs **another chain's state** is off-chain; anything verifiable **inside one pool's
transaction** is on-chain.

### 3.5 Live trade (2026-12-04)

One cycle of the TypeScript bot in LIVE mode on the real testnets, during NYSE regular hours (13:21 New York,
18:21 UTC). Record: [`/api/cycles/7de7b0d7-9956-400b-b85c-d4ae57ca9f4f`](https://api-equitymesh.projectdeadwood.my.id/api/cycles/7de7b0d7-9956-400b-b85c-d4ae57ca9f4f).
The reference price came from the feed (simulated source).

| Step | What | Result |
|---|---|---|
| 1 | `PriceShock.s.sol` on Base Sepolia, NVDA +2% ([tx](https://sepolia.basescan.org/tx/0xcfba8428c54591cbbd987ade2ffc74075ba3f5b9e5910849effacaf74b656154)) | Base mNVDA pool at 183.60 mUSDT; Unichain and Sepolia at 180.00; reference 180.00 (age 22 s) |
| 2 | Bot cycle, LIVE | NVDA `APPROVED` (gap 2.00%, all 8 checks pass); AAPL, ZM, MSFT `NO_GROSS_EDGE` (gap 0) |
| 3 | Execution | **`EXECUTED`**: buy on Unichain Sepolia, sell on Base Sepolia, both legs confirmed in 1.8 s |
| 4 | `PriceShock.s.sol` on Base Sepolia and Unichain Sepolia, after the trade | one swap per chain to move both pools back |

| | Buy leg: Unichain Sepolia | Sell leg: Base Sepolia |
|---|---|---|
| Swap | 1,729.084550 mUSDT → 9.544300 mNVDA | 9.544300 mNVDA → 1,741.052986 mUSDT |
| Min-out (quote − 0.50%) | 9.496579 mNVDA | 1,732.347721 mUSDT |
| Tx | [`0x93a399bd797240bab31529f5cf08318f5fc16696b9e03f08104db93c6df413e8`](https://sepolia.uniscan.xyz/tx/0x93a399bd797240bab31529f5cf08318f5fc16696b9e03f08104db93c6df413e8) | [`0x9b3ac2650ac2b3f7c4712eb9a62554eb8f5bfbe7e3e07feaf6fbb213e3f31c04`](https://sepolia.basescan.org/tx/0x9b3ac2650ac2b3f7c4712eb9a62554eb8f5bfbe7e3e07feaf6fbb213e3f31c04) |
| Block | 69,556,077 | 67,433,178 |
| Gas used | 151,649 | 151,930 |
| `EquityMeshSwap` events (bot tag) | 1 | 1 |

| (mUSDT) | Estimated | Actual |
|---|---|---|
| Mid-price edge | +34.581691 | +34.581691 |
| − LP fee, buy (0.30%) | −5.187253 | −5.187253 |
| − LP fee, sell (0.30%) | −5.257000 | −5.257000 |
| − Price impact | −12.169002 | −12.169002 |
| **Gross** | **+11.968436** | **+11.968436** |
| − Gas incl. L1 fee (buy + sell) | −0.006567 | −0.006677 |
| − Rebalance reserve (10 bps) | −1.729084 | −1.729084 |
| **Net** | **+10.232785** | **+10.232675** |

Fills matched the quotes and the pre-send simulations to the unit (no slippage used). Real gas was ~152k per swap
against the 160k estimate. The gap across the three venues fell from 2.00% to 1.29%: the traded pair (Base vs
Unichain) moved toward the 0.60% round-trip LP fee, and the remaining gap is Base against Ethereum Sepolia, which
still sat at the reference price.

---

## 4. Backend services and hosting

```mermaid
flowchart LR
    DEV(["Push / merge to main"]) --> CI
    subgraph CI["GitHub Actions: backend.yml / landing.yml"]
        direction TB
        T["test<br/>typecheck + tests"] --> I["image<br/>build, push to GHCR<br/>equitymesh-backend:sha"]
        I --> D["deploy<br/>SSH, deploy-only key"]
    end
    D --> S
    subgraph S["Server: /opt/equitymesh"]
        direction TB
        SH["deploy.sh<br/>pull image, compose up,<br/>health checks, rollback"] --> C["Docker Compose<br/>feed, bot, noise, indexer, api, landing"]
    end
    C --> N["nginx (host)<br/>TLS, GET only, CORS *, rate limit"]
    N --> PUB(["api-equitymesh.projectdeadwood.my.id<br/>equitymesh.projectdeadwood.my.id"])
```

One backend image (`Dockerfile`) runs five services (`docker-compose.yml`), plus the landing page in its own image:

| Service | Runs | Limits (cpus / memory) | Notes |
|---|---|---|---|
| `feed` | `feed` launcher (`tsx src/cli.ts start`) | 0.20 / 384 MB | Port bound to 127.0.0.1; only `/api/v1/prices` is public through nginx, the feed admin API is private |
| `bot` | `bot/src/cli/run.ts --live` | 0.30 / 512 MB | Sends trades only when `ops.env` sets `DRY_RUN=false` (default `DRY_RUN=true`); LIVE since 2026-12-05. `MARKET_HOURS=off`; reads the feed at `http://feed:3000`; reads the control settings every cycle |
| `noise` | `bot/src/cli/noise.ts` | 0.20 / 384 MB | Noise trader: pushes one random stock's pool 3.5-4.5% from the feed price, waits until the bot closed the gap, pauses 3-10 min, next chain. Own wallet. Idle unless `ops.env` sets `NOISE_MODE=live` (until `NOISE_UNTIL`) |
| `indexer` | `indexer/src/cli.ts` | 0.20 / 512 MB | Own public RPCs for Unichain and Sepolia log scans; polls every 6 s |
| `api` | `next start` in `dashboard/` | 1.0 / 2 GB | No wallet keys mounted; reads the database, and writes only the control settings (`POST /api/control`, server-only, needs `CONTROL_TOKEN`) |
| `landing` | static export of `landing/` behind unprivileged nginx | 1.0 / 2 GB | Opt-in `landing` profile; deployed by `landing.yml`, not by the backend deploy |

Keys live only in `contracts/.env` on the host, mounted read-only into `feed`, `bot`, `noise` and `indexer`. One wallet
per sender: the feed pushes from the deployer, the bot trades from the bot wallet, the noise trader from its own. Data
(SQLite, feed state, bot cycle log) lives in `./data` on the host.

Operating switches are not in git and survive deploys: `deploy/ops.defaults.env` (in git) sets `DRY_RUN=true` and
`NOISE_MODE=off`; an optional `ops.env` on the server overrides them (`DRY_RUN=false`, `NOISE_MODE=live`,
`NOISE_UNTIL`, `CONTROL_TOKEN`).

**Control** ([CONTROL_API.md](CONTROL_API.md)): while the bot runs, an operator, a script or a chat AI
([AI_SPEC.md](AI_SPEC.md)) can raise the minimum net profit per stock and pause / focus chains. The settings live in
the shared database, the bot reads them at the start of every cycle and re-checks the limits itself, and the risk
engine policy below cannot be changed this way. All container ports bind to 127.0.0.1; the host's nginx
serves:

- **https://api-equitymesh.projectdeadwood.my.id**: the read-only API (`/api/*`) and feed prices
  (`/api/v1/prices/symbol/NASDAQ/<TICKER>`). GET only, CORS `*`, rate limited; everything else returns 404.
- **https://equitymesh.projectdeadwood.my.id**: the landing page.

CI/CD:

- `backend.yml`: every push to `main` that touches the backend (bot, indexer, feed, packages, dashboard, deployment
  JSONs, Docker, deploy files) runs typecheck + tests, builds `ghcr.io/azkawm/equitymesh-backend:<sha>`, and deploys it
  over SSH. On the server the deploy key can only run `deploy.sh`, which pulls the image, restarts Compose and checks
  health (feed and api healthy, a new bot cycle, the public `/api/health`). Any failure rolls back to the previous
  commit and image. Docs-only changes do not deploy.
- `landing.yml`: every push to `main` that touches `landing/` runs its checks, builds
  `ghcr.io/azkawm/equitymesh-landing:<sha>` with the public URLs baked in, and runs `deploy-landing <sha>` with the
  same key: swap the container, wait for it and the public page, roll back to the previous image on failure. It never
  moves the backend's checkout.
- `frontend.yml`: lint, typecheck, test and production build of `landing/` and `dashboard/` on pull requests and
  pushes. Checks only. The dashboard ships inside the backend image, so `backend.yml` deploys it.

Runbook: [`deploy/README.md`](../deploy/README.md).

---

## 5. Verification summary

Counts from `npm test` (all workspaces) and `forge test` on 2026-12-05.

| Suite | Tests | Network |
|---|---|---|
| `MockUSDT.t.sol`, `MockOracle.t.sol` | 8 | none |
| `MockStock8056.t.sol` (incl. ERC-165 IDs vs spec, fuzz) | 16 | none |
| `StockUIMultiplier.t.sol` | 5 | none |
| `EquityMeshHook.t.sol` (local PoolManager) | 14 | none |
| `EquityMeshRouter.t.sol` (local PoolManager + hook) | 10 | none |
| `fork/CrossChainArb.fork.t.sol`: profit / net loss / no profit / paused venue | 4 | forks of Base Sepolia + Unichain Sepolia |
| `bot` (vitest): math, config, monitor, price API, strategy, risk, executor with fake chains, breaker, market hours, SaucerSwap venue, cycle record, SQLite sink | 119 | none |
| `packages/db` | 16 | none |
| `indexer` | 17 | none |
| `feed` | 5 | none |
| `dashboard` | 27 | none |
| `landing` | 17 | none |
| Bot on the real testnets: live trade (§3.5) | manual | Base Sepolia, Unichain Sepolia |

Totals: 53 Foundry unit tests + 4 fork tests; 201 TypeScript tests.

Fork scenario outcomes on Base Sepolia + Unichain Sepolia forks (deterministic baseline, mNVDA / mUSDT pools with
USD 500,000 full-range depth, oracle 180 USD):

| Scenario | Base / Unichain vs oracle | Gap | Outcome | Gross → Net |
|---|---|---|---|---|
| 1 Profit | −2.00% / +2.00% | 4.08% | Executed 4,219.03 mUSDT, gap closes to 0.60% | +72.33 → **+68.09 mUSDT** |
| 2 Gross profit, net loss | −0.40% / +0.34% | 0.75% | Rejected `NET_PROFIT_BELOW_MINIMUM` | +0.13 → **−0.07 mUSDT** (est.) |
| 3 No profit | −0.20% / +0.19% | 0.40% | No action `NO_GROSS_EDGE` | negative at any size |
| 4 Venue paused by hook | −2.00% / +2.00%, Unichain paused | — | No action `INSUFFICIENT_ACTIVE_VENUES` | — |

The gap after scenario 1 settles at 0.60%, exactly the round-trip LP fee: arbitrage stops where it stops paying.

---

## 6. Known limitations and open items

- **Not atomic across chains.** One leg can fill while the other fails. The bot simulates both legs before sending,
  retries a failed leg once within a loss limit, and otherwise opens the circuit breaker for a human; it does not
  unwind automatically.
- **Simulated reference prices.** The feed's source is `simulation`, so prices move only when someone changes them.
  Real providers (Twelve Data, Finnhub) are supported by the feed but not used. Demos must say the prices are simulated.
- **The on-chain PriceOracle is informational.** The bot reads the feed's HTTP API, not the PriceOracle; no EquityMesh
  contract reads it either. The indexer and dashboard show its updates. The ETH / USD MockOracle stays a placeholder
  (3,000).
- **Pools do not follow the reference price.** If a stock's reference moves more than 10% from its pools, every trade in
  that stock is rejected with `POOL_ORACLE_DEVIATION` until the pools are moved (`PriceShock.s.sol`).
- **ERC-8056 multiplier is read, not applied.** The bot logs each stock's `uiMultiplier` but compares raw pool prices
  with the reference. A multiplier other than 1.0 would show up as a price gap.
- **Inventory model.** Rebalancing inventory between chains is modelled as a 10 bps reserve, not executed. A bridge
  (e.g. LayerZero OFT) was considered and deferred.
- **Mock assets.** mUSDT and the stock tokens are mocks, minted by the owner. No real tokenized stock or issuer is
  integrated.
- **Executor tag is self-reported** (`hookData`). Use the router's `SwapExecuted.trader` for anything that must be trusted.
- **One trade per cycle.** The bot trades only the cheapest against the richest venue, for the one stock with the best
  estimated net. Pausing one venue leaves the other two trading; a stock halts only when fewer than two venues are
  active (scenario 4).
- **Fork tests are narrower than the bot.** They cover the two L2s and mNVDA only, with a policy gas price (0.02 gwei)
  and no OP-stack L1 data fee. The TypeScript bot uses live gas plus the L1 fee.
- **Ethereum Sepolia is slow and state-expensive.** 12 s blocks (vs ~1-2 s on the L2s) widen the window in which only
  one leg has filled; Amsterdam gas pricing needs `--slow --skip-simulation` for scripts (§2.3).
- **The server bot is DRY_RUN.** Live trades are run by an operator with the owner's OK. The server also sets
  `MARKET_HOURS=off` for demos; the default (`enforce`) trades only in NYSE regular hours.
- **Hedera is deployed** (testnet 296, NVDA only, SaucerSwap V2); trades that touch it are rare. Every live trade so far was chosen by the deterministic baseline; the opt-in AI selector ([AI_SELECTOR.md](AI_SELECTOR.md)) has not yet chosen a live trade.
- **Unichain Sepolia RPC.** The public RPC sometimes answers "Requested resource not found"; the bot skips that cycle.
