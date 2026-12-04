# EquityMesh: Contracts

Cross-chain arbitrage infrastructure for **tokenized stocks** on Uniswap v4.
An AI strategy proposes, a deterministic risk engine validates, and an executor performs only approved actions.
This folder holds the on-chain side, built with [Foundry](https://book.getfoundry.sh/).

📐 **Architecture, diagrams and design decisions:** [`../docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md)
🤖 **Bot spec (cycle log, failed-leg policy, strategy/AI interface):** [`../docs/BOT_SPEC.md`](../docs/BOT_SPEC.md)

```mermaid
flowchart LR
    BOT(["Bot / noise trader"]) -->|"swap: min-out + deadline"| ROUTER["EquityMeshRouter"]
    OWNER(["Owner"]) -->|"liquidity (owner only)"| ROUTER
    ROUTER --> PM["Uniswap v4 PoolManager"]
    PM -->|"beforeInitialize / beforeSwap / afterSwap"| HOOK["EquityMeshHook<br/>allowlist, pause, size cap, events"]
    PM --- POOL[("one pool per stock: mNVDA / mAAPL / mZM / mMSFT vs mUSDT<br/>MockStock8056 (ERC-8056) + MockUSDT")]
    FEED["Price feed API + PriceOracle<br/>reference price (USD)"] -.-> BOT
```

## Contracts

| Contract | Purpose |
|---|---|
| [`EquityMeshHook`](src/EquityMeshHook.sol) | Uniswap v4 hook: owner-only pool creation, emergency pause, per-swap size limit, `EquityMeshSwap` event |
| [`EquityMeshRouter`](src/EquityMeshRouter.sol) | Exact-input swaps with **on-chain** min-out + deadline; owner-only liquidity |
| [`MockStock8056`](src/MockStock8056.sol) | Synthetic tokenized stock (mNVDA, mAAPL, mZM, mMSFT; 18 decimals), ERC-20 + [ERC-8056](https://eips.ethereum.org/EIPS/eip-8056) Scaled UI Amount (splits) |
| [`MockUSDT`](src/MockUSDT.sol) | Quote asset: Mock USDT (mUSDT), **6 decimals**. Token decimals are defined once in [`script/utils/PriceMath.sol`](script/utils/PriceMath.sol) |
| [`MockOracle`](src/MockOracle.sol) | Chainlink-style price, 8 decimals (stock / USD, ETH / USD). The bot takes the ETH price from it for gas costing; the stock reference price comes from the team price feed unless `PRICE_SOURCE=onchain` |
| [`ScaledUIMultiplier`](src/ScaledUIMultiplier.sol) | ERC-8056 multiplier logic shared by `MockStock8056` and `StockUIMultiplier` |
| [`StockUIMultiplier`](src/StockUIMultiplier.sol) | ERC-8056 companion for tokens that cannot carry the extension (Hedera HTS stocks) |

All contracts are **non-upgradeable** and **testnet-only mocks** where named `Mock*`.

## Live deployments

Deployed **2026-12-04** on Base Sepolia, Unichain Sepolia and Ethereum Sepolia with
[`DeployEquityMesh`](script/DeployEquityMesh.s.sol) + [`AddStock`](script/AddStock.s.sol):

- four stocks, **mNVDA, mAAPL, mZM, mMSFT** (18 decimals, ERC-8056), each in its own pool against **mUSDT** (6 decimals)
- one shared `EquityMeshHook` + `EquityMeshRouter` per chain; pools: 0.30% fee, tick spacing 60, full range, $500k per side
- hook limit $25k mUSDT per swap (stock side: the same at the starting price, +10%)
- starting prices (USD): NVDA 180, AAPL 240, ZM 80, MSFT 410
- bot and noise trader: $100k mUSDT + $100k of each stock per chain

The source of truth is [`deployments/<chainId>.json`](deployments/) (pool IDs, start blocks, decimals); the bot,
indexer and dashboard read those files. Earlier deployments (mMTLA / mIDR, 2026-12-03; mUSD, 2026-11) are in
[`deployments/archive/`](deployments/archive/).

### Shared contracts

| | Base Sepolia (`84532`) | Unichain Sepolia (`1301`) | Sepolia (`11155111`) |
|---|---|---|---|
| EquityMeshRouter | [`0x77dfe6e97C566d5866E625dc91521E86cFDb85aB`](https://sepolia.basescan.org/address/0x77dfe6e97C566d5866E625dc91521E86cFDb85aB) | [`0xbdD093829336015415BF81d2E6f83c20971a7250`](https://sepolia.uniscan.xyz/address/0xbdD093829336015415BF81d2E6f83c20971a7250) | [`0xD41707335902eb9a3BfbC9Fee1621DF36e3310b9`](https://sepolia.etherscan.io/address/0xD41707335902eb9a3BfbC9Fee1621DF36e3310b9) |
| EquityMeshHook | [`0x46e038d6dED316013FBdedcEf9DFaa483bd5A0c0`](https://sepolia.basescan.org/address/0x46e038d6dED316013FBdedcEf9DFaa483bd5A0c0) | [`0x305862529689537E7cC5704Ba5Ee039ac1Ab20C0`](https://sepolia.uniscan.xyz/address/0x305862529689537E7cC5704Ba5Ee039ac1Ab20C0) | [`0xA4D4Bb0B58918369A9B478cD74046e60A3CD60C0`](https://sepolia.etherscan.io/address/0xA4D4Bb0B58918369A9B478cD74046e60A3CD60C0) |
| MockUSDT (mUSDT, 6 dec) | [`0xe156b728dFFbA692f9f9E75D70643BdBBAb977AF`](https://sepolia.basescan.org/address/0xe156b728dFFbA692f9f9E75D70643BdBBAb977AF) | [`0xcF4ebD161480c0d74f01D3b8360e21d0aFf5f918`](https://sepolia.uniscan.xyz/address/0xcF4ebD161480c0d74f01D3b8360e21d0aFf5f918) | [`0xED78656e94Fa79deAe397D03244b024D8D659b21`](https://sepolia.etherscan.io/address/0xED78656e94Fa79deAe397D03244b024D8D659b21) |
| ETH / USD MockOracle | [`0xbdD093829336015415BF81d2E6f83c20971a7250`](https://sepolia.basescan.org/address/0xbdD093829336015415BF81d2E6f83c20971a7250) | [`0x4aeda184Dfc2459faAefAd6C8ab0e48e779f832C`](https://sepolia.uniscan.xyz/address/0x4aeda184Dfc2459faAefAd6C8ab0e48e779f832C) | [`0xFb3eF7229165D96c18eDA3e3E4D0895E7E3f87D9`](https://sepolia.etherscan.io/address/0xFb3eF7229165D96c18eDA3e3E4D0895E7E3f87D9) |
| PriceOracle (team price feed) | [`0xD6ABE547823c57FCCAe11C11dcb0E1F6e080ae3A`](https://sepolia.basescan.org/address/0xD6ABE547823c57FCCAe11C11dcb0E1F6e080ae3A) | [`0xe18602490813d45D2F88860968B910B236D06564`](https://sepolia.uniscan.xyz/address/0xe18602490813d45D2F88860968B910B236D06564) | [`0x22556c41c0e55d719312586ed94b1b337cbe0fae`](https://sepolia.etherscan.io/address/0x22556c41c0e55d719312586ed94b1b337cbe0fae) |
| Uniswap v4 PoolManager | [`0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408`](https://sepolia.basescan.org/address/0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408) | [`0x00B036B58a818B1BC34d502D3fE730Db729e62AC`](https://sepolia.uniscan.xyz/address/0x00B036B58a818B1BC34d502D3fE730Db729e62AC) | [`0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`](https://sepolia.etherscan.io/address/0xE03A1074c86CFeDd5C142C4F04F1a1536e203543) |

### Stocks

| | Base Sepolia (`84532`) | Unichain Sepolia (`1301`) | Sepolia (`11155111`) |
|---|---|---|---|
| mNVDA token | [`0x37eC248BE66e45181D1Fe7e51B09fe1e4750737c`](https://sepolia.basescan.org/address/0x37eC248BE66e45181D1Fe7e51B09fe1e4750737c) | [`0x77dfe6e97C566d5866E625dc91521E86cFDb85aB`](https://sepolia.uniscan.xyz/address/0x77dfe6e97C566d5866E625dc91521E86cFDb85aB) | [`0x353194D3C00806500b7DfE920ae430222dCC6457`](https://sepolia.etherscan.io/address/0x353194D3C00806500b7DfE920ae430222dCC6457) |
| NVDA / USD MockOracle | [`0x0368f5d09D8a97f256abFd708DDb938765Db943A`](https://sepolia.basescan.org/address/0x0368f5d09D8a97f256abFd708DDb938765Db943A) | [`0xF660b18329e05971c5622885355c528EDe1A34e1`](https://sepolia.uniscan.xyz/address/0xF660b18329e05971c5622885355c528EDe1A34e1) | [`0x46578B44E606D946f48C604792B70dc39dD3469E`](https://sepolia.etherscan.io/address/0x46578B44E606D946f48C604792B70dc39dD3469E) |
| mAAPL token | [`0x058B5932c62753A62212B29C9839D135fd9b093F`](https://sepolia.basescan.org/address/0x058B5932c62753A62212B29C9839D135fd9b093F) | [`0x1907c7625B9a1F94640659111b81000d8895A2db`](https://sepolia.uniscan.xyz/address/0x1907c7625B9a1F94640659111b81000d8895A2db) | [`0xF660b18329e05971c5622885355c528EDe1A34e1`](https://sepolia.etherscan.io/address/0xF660b18329e05971c5622885355c528EDe1A34e1) |
| AAPL / USD MockOracle | [`0x2bA17910a347E1E075C81bf2571FDC403F3a8AE8`](https://sepolia.basescan.org/address/0x2bA17910a347E1E075C81bf2571FDC403F3a8AE8) | [`0xB5eFe1885a9dab51331FAd57f734437f64EBbd77`](https://sepolia.uniscan.xyz/address/0xB5eFe1885a9dab51331FAd57f734437f64EBbd77) | [`0x37eC248BE66e45181D1Fe7e51B09fe1e4750737c`](https://sepolia.etherscan.io/address/0x37eC248BE66e45181D1Fe7e51B09fe1e4750737c) |
| mZM token | [`0x990Fc495E6631859040749F443d7D521f4a44674`](https://sepolia.basescan.org/address/0x990Fc495E6631859040749F443d7D521f4a44674) | [`0xAb3645D29d67b35D2aA2F42470EDA0dA835D2893`](https://sepolia.uniscan.xyz/address/0xAb3645D29d67b35D2aA2F42470EDA0dA835D2893) | [`0xB5eFe1885a9dab51331FAd57f734437f64EBbd77`](https://sepolia.etherscan.io/address/0xB5eFe1885a9dab51331FAd57f734437f64EBbd77) |
| ZM / USD MockOracle | [`0xe6E5c90E070431865a157EFe2D3452950078CF8B`](https://sepolia.basescan.org/address/0xe6E5c90E070431865a157EFe2D3452950078CF8B) | [`0xfb409079b11a7F3220aaF6667DfD950B327CDefa`](https://sepolia.uniscan.xyz/address/0xfb409079b11a7F3220aaF6667DfD950B327CDefa) | [`0x058B5932c62753A62212B29C9839D135fd9b093F`](https://sepolia.etherscan.io/address/0x058B5932c62753A62212B29C9839D135fd9b093F) |
| mMSFT token | [`0x5B5756249A3B8BaF60Ea76ab4b2BEe3f7FBC817d`](https://sepolia.basescan.org/address/0x5B5756249A3B8BaF60Ea76ab4b2BEe3f7FBC817d) | [`0x6e60Dcf476F61F807cE3B58a16Ac460D1C82D133`](https://sepolia.uniscan.xyz/address/0x6e60Dcf476F61F807cE3B58a16Ac460D1C82D133) | [`0xfb409079b11a7F3220aaF6667DfD950B327CDefa`](https://sepolia.etherscan.io/address/0xfb409079b11a7F3220aaF6667DfD950B327CDefa) |
| MSFT / USD MockOracle | [`0xc54cAE13b3c71FD518C4FB9225160c86F7F2A812`](https://sepolia.basescan.org/address/0xc54cAE13b3c71FD518C4FB9225160c86F7F2A812) | [`0x22556C41c0E55D719312586ED94b1B337CBE0Fae`](https://sepolia.uniscan.xyz/address/0x22556C41c0E55D719312586ED94b1B337CBE0Fae) | [`0x990Fc495E6631859040749F443d7D521f4a44674`](https://sepolia.etherscan.io/address/0x990Fc495E6631859040749F443d7D521f4a44674) |

### Wallets

| | Base Sepolia (`84532`) | Unichain Sepolia (`1301`) | Sepolia (`11155111`) |
|---|---|---|---|
| Deployer (admin) | [`0x247E2A6926d23C827676A4BD8fA0a8F750f01285`](https://sepolia.basescan.org/address/0x247E2A6926d23C827676A4BD8fA0a8F750f01285) | [`0x247E2A6926d23C827676A4BD8fA0a8F750f01285`](https://sepolia.uniscan.xyz/address/0x247E2A6926d23C827676A4BD8fA0a8F750f01285) | [`0x247E2A6926d23C827676A4BD8fA0a8F750f01285`](https://sepolia.etherscan.io/address/0x247E2A6926d23C827676A4BD8fA0a8F750f01285) |
| Bot | [`0xd94C52bC2aBf91984b37A00C00cB77646edc47E0`](https://sepolia.basescan.org/address/0xd94C52bC2aBf91984b37A00C00cB77646edc47E0) | [`0xd94C52bC2aBf91984b37A00C00cB77646edc47E0`](https://sepolia.uniscan.xyz/address/0xd94C52bC2aBf91984b37A00C00cB77646edc47E0) | [`0xd94C52bC2aBf91984b37A00C00cB77646edc47E0`](https://sepolia.etherscan.io/address/0xd94C52bC2aBf91984b37A00C00cB77646edc47E0) |
| Noise trader | [`0x4d75605E5774bF3b616378258678878c513Ae4f5`](https://sepolia.basescan.org/address/0x4d75605E5774bF3b616378258678878c513Ae4f5) | [`0x4d75605E5774bF3b616378258678878c513Ae4f5`](https://sepolia.uniscan.xyz/address/0x4d75605E5774bF3b616378258678878c513Ae4f5) | [`0x4d75605E5774bF3b616378258678878c513Ae4f5`](https://sepolia.etherscan.io/address/0x4d75605E5774bF3b616378258678878c513Ae4f5) |

### Price feed: PriceOracle (2026-12-05)

`PriceOracle` is the team price feed's contract ([hafidabid/mock-oracle-multichain](https://github.com/hafidabid/mock-oracle-multichain);
not in this folder). It was deployed with `npm run feed:deploy` from the repo root, see [`../feed/README.md`](../feed/README.md):

- roles: admin + asset manager = deployer, updater (pushes prices) = bot
- `maxPriceAge` 3600 s (admin can change it with `setMaxPriceAge`)
- the feed pushes all four prices in one transaction per chain every 10 minutes, or earlier on a 0.5% move
- addresses, roles and start blocks: [`../feed/oracles.json`](../feed/oracles.json) (the indexer reads it)

The bot does not read this contract: it reads the same prices from the feed's HTTP API every cycle.

### Hedera testnet (SaucerSwap V2): not deployed yet

Hedera has no Uniswap v4, so its venue is a SaucerSwap V2 pool with HTS tokens (8-decimal stock),
`MockOracle`s and the `StockUIMultiplier` companion. It is deployed by the TypeScript script in
[`../hedera/`](../hedera/README.md) (Hedera SDK + JSON-RPC relay, not Foundry), which writes `deployments/296.json`.

## How to deploy

### EVM chains (Foundry)

Deploy once per chain; dry-run first (drop `--broadcast`; writes `deployments/dry-run/`).

```shell
forge script script/CheckBalances.s.sol                          # ETH of every wallet on every chain
forge script script/Disburse.s.sol --rpc-url base_sepolia --broadcast   # fund bot + noise trader first

# first stock(s): token, oracle, hook, router, pools, liquidity, inventory, approvals
STOCKS=NVDA PRICE_NVDA=180 forge script script/DeployEquityMesh.s.sol --rpc-url base_sepolia --broadcast
# more stocks on the same hook + router
STOCKS=AAPL,ZM,MSFT PRICE_AAPL=240 PRICE_ZM=80 PRICE_MSFT=410 \
  forge script script/AddStock.s.sol --rpc-url base_sepolia --broadcast
forge script script/SmokeTest.s.sol --rpc-url base_sepolia --broadcast  # bot round-trip swap
```

Use `--rpc-url unichain_sepolia` / `sepolia` for the other chains; Ethereum Sepolia always needs
`--slow --skip-simulation` (below). Keys and RPC URLs come from `.env` (`DEPLOYER_PRIVATE_KEY`,
`BOT_PRIVATE_KEY`, `NOISE_TRADER_PRIVATE_KEY`; the deploy also sends the bot's and noise trader's approvals).

### Price feed PriceOracle

```shell
# from the repo root; the feed repo is cloned next to it (../mock-oracle-multichain, npm install + npm run compile)
npm run feed:plan                                                  # read-only: wallets, balances, gas estimate
npm run feed:deploy -- --chain 84532 --chain 1301 --chain 11155111 # deploy + record feed/oracles.json
npm run feed:seed && npm run feed:start                            # register tickers / tokens, start pushing
```

### Hedera

```shell
cd hedera && npm install && npm run plan    # read-only: steps + HBAR budget (~350 HBAR)
npm run deploy -- --only accounts           # then one step at a time; see hedera/README.md
```

## Layout

```
contracts/
├── src/                        # deployable contracts
│   └── interfaces/             # ERC-8056 interfaces
├── script/
│   ├── DeployEquityMesh.s.sol  # full stack + first stock(s), one chain per run
│   ├── AddStock.s.sol          # more stocks on an existing hook + router
│   ├── SetPaused.s.sol         # pause / resume every pool on a chain (hook owner)
│   ├── SmokeTest.s.sol         # post-deploy: bot round-trip swap
│   ├── PriceShock.s.sol        # noise trader: move a pool to a target price
│   ├── CheckBalances.s.sol     # ETH balances of all wallets, all chains
│   ├── Disburse.s.sol          # top up bot + noise trader with ETH
│   ├── RefreshOracle.s.sol     # oracle heartbeat: re-post prices (stale after 1h)
│   └── utils/                  # Chains, HookMiner, PriceMath (decimals), DeploymentLib, Parse
├── test/
│   ├── *.t.sol                 # unit tests (local PoolManager, no RPC)
│   ├── fork/                   # cross-chain arbitrage cycle on Base + Unichain Sepolia forks
│   └── utils/Fmt.sol           # log formatting
└── deployments/<chainId>.json  # source of truth for addresses; archive/ holds old deployments
```

## Setup

```shell
cp .env.example .env      # then fill in RPC URLs + TESTNET-ONLY private keys
forge build
```

`.env` is git-ignored. Never commit keys, and never reuse a key that holds real funds.
RPC aliases `base_sepolia`, `unichain_sepolia` and `sepolia` (from `foundry.toml`) read the URLs in `.env`.

## Test

```shell
forge test --no-match-path "test/fork/*"          # 53 unit tests, no network
forge test --match-path "test/fork/*" -vv -j 1    # 4 fork scenarios with full cycle logs
```

The fork scenarios print a full cycle: market snapshot → strategy → 8 risk checks → execution → estimated vs actual cost breakdown.
They fork the two L2s only; Ethereum Sepolia runs the same code and is not forked (slow, no new code path).

## Scripts

All prices are in USD (the quote currency, mUSDT). Scripts that touch one stock take `STOCK=<TICKER>`.

```shell
# wallets
forge script script/CheckBalances.s.sol
forge script script/Disburse.s.sol --rpc-url base_sepolia --broadcast

# deploy: see "How to deploy" above

# MockOracle heartbeat: only needed with the bot's PRICE_SOURCE=onchain (stale after 1h)
STOCK=NVDA ORACLE_PRICE=183.5 forge script script/RefreshOracle.s.sol --rpc-url base_sepolia --broadcast

# demo: open a +2% NVDA gap on Base Sepolia (180 -> 183.6), then reset
STOCK=NVDA SHOCK_TARGET=183.6 forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast
STOCK=NVDA SHOCK_TARGET=180   forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast

# emergency pause of every pool on one chain
PAUSED=true forge script script/SetPaused.s.sol --rpc-url base_sepolia --broadcast
```

### Ethereum Sepolia: always `--slow --skip-simulation`

Sepolia runs the Amsterdam hardfork, which prices new state about 7x higher than the `cancun` rules forge
simulates with:

| | Base Sepolia / forge estimate | Ethereum Sepolia |
|---|---|---|
| EquityMeshRouter deploy | 1.39M gas | 9.75M gas |
| 0.02 ETH to an empty wallet | 21k gas | 207k gas |
| Router swap | ~152k gas | ~272k gas |

With a plain `--broadcast` the gas limits are too low and transactions run out of gas. `--skip-simulation`
makes forge take each gas limit from the node (`eth_estimateGas`); `--slow` sends one transaction at a time.
Fund the bot and noise trader **before** deploying, because the deploy sends their token approvals.

```shell
forge script script/Disburse.s.sol         --rpc-url sepolia --broadcast --slow --skip-simulation
forge script script/DeployEquityMesh.s.sol --rpc-url sepolia --broadcast --slow --skip-simulation
forge script script/SmokeTest.s.sol        --rpc-url sepolia --broadcast --slow --skip-simulation
```

Local rehearsals: anvil 1.8.5 forks of Sepolia under-estimate transfers to empty accounts, so fund wallets
with `anvil_setBalance` there instead of `Disburse`.

⚠️ `DeployEquityMesh` deploys a **fresh, independent** set of contracts every time it is broadcast and overwrites `deployments/<chainId>.json`. Run it once per chain.

## Status

| Piece | Status |
|---|---|
| Contracts + unit tests | ✅ Done |
| Deployed on Base Sepolia, Unichain Sepolia, Sepolia (4 stocks / mUSDT) | ✅ Live 2026-12-04 |
| Price feed PriceOracle on the same three chains | ✅ Deployed 2026-12-05 |
| Hedera / SaucerSwap V2 venue (NVDA) | 🛠️ Code ready, deploy pending (HBAR) |
| Deterministic arbitrage cycle (strategy, risk engine, executor) | 🧪 Proven in fork tests |
| TypeScript bot (`../bot`) | ✅ Live: first real cross-chain trade 2026-11-30 on the previous mUSD deployment, net +20.48 mUSD ([architecture §3.5](../docs/ARCHITECTURE.md#35-first-live-trade-2026-11-30)) |
| Reference price: bot reads the team price feed's HTTP API; MockOracle is only used for gas costing, scripts, fork tests and `PRICE_SOURCE=onchain` | ✅ Integrated 2026-12-05 |
| AI strategy, dashboard | 🛠️ Planned (see [architecture §3](../docs/ARCHITECTURE.md#3-end-to-end-architecture)) |
