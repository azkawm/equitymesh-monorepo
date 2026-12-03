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
    PM --- POOL[("mMTLA / mIDR pool<br/>MockStock8056 (ERC-8056) + MockIDR")]
    ORACLE["MockOracle<br/>reference price (IDR)"] -.-> BOT
```

## Contracts

| Contract | Purpose |
|---|---|
| [`EquityMeshHook`](src/EquityMeshHook.sol) | Uniswap v4 hook: owner-only pool creation, emergency pause, per-swap size limit, `EquityMeshSwap` event |
| [`EquityMeshRouter`](src/EquityMeshRouter.sol) | Exact-input swaps with **on-chain** min-out + deadline; owner-only liquidity |
| [`MockStock8056`](src/MockStock8056.sol) | Synthetic tokenized stock (deployed as Mock MTLA / mMTLA), ERC-20 + [ERC-8056](https://eips.ethereum.org/EIPS/eip-8056) Scaled UI Amount (splits) |
| [`MockIDR`](src/MockIDR.sol) | Quote asset: Mock IDR (mIDR), **2 decimals** like IDRX. Token decimals are defined once in [`script/utils/PriceMath.sol`](script/utils/PriceMath.sol) |
| [`MockOracle`](src/MockOracle.sol) | Chainlink-style price, 8 decimals (mMTLA / IDR, ETH / IDR). The bot takes the ETH price from it for gas costing; the stock reference price comes from the TorontoX API unless `PRICE_SOURCE=onchain` |

All contracts are **non-upgradeable** and **testnet-only mocks** where named `Mock*`.

## Live deployments

Deployed 2026-12-03 on Base Sepolia (`84532`), Unichain Sepolia (`1301`) and Ethereum Sepolia (`11155111`):
stock **mMTLA** at 700 IDR, quote **mIDR**, 10B mIDR of liquidity per side, hook limits 500M mIDR / 700k mMTLA per swap.
Full address lists are in [`deployments/`](deployments/) and in the [architecture doc](../docs/ARCHITECTURE.md#22-live-deployments-).

| | Base Sepolia | Unichain Sepolia | Sepolia |
|---|---|---|---|
| EquityMeshRouter | `0x364742E24a23A1FA42DD0a8059733049e734CBC7` | `0x364742E24a23A1FA42DD0a8059733049e734CBC7` | `0x811A22C255C84AfF488714EFc5443cA0436bD304` |
| EquityMeshHook | `0x092CE3f4E62252b053B8eBDeA9f299234C4620C0` | `0xc94D720953aD24A216398448AEC5e2F9Cb3060C0` | `0xFF0A890d4620DCb6e168B6a547685730f0Ab60C0` |
| MockStock8056 (mMTLA) | `0x877f54eD94CE1cc9D253792fd83D94299C079C92` | `0x877f54eD94CE1cc9D253792fd83D94299C079C92` | `0x29cd189a933cDD6D196c7bF4C540E1D2fb72B675` |
| MockIDR (mIDR) | `0xdba10bF39b4080Be172D5cD19983a7a034528299` | `0xdba10bF39b4080Be172D5cD19983a7a034528299` | `0x1F59085B2486aBC39E40CA68fd2bF905Ead04626` |
| Stock oracle (mMTLA / IDR) | `0x88e582F5BBCC7736Cac84cc7D688d18d2F37c3f8` | `0x88e582F5BBCC7736Cac84cc7D688d18d2F37c3f8` | `0xC7177194466b814F8804f7a52fdcEaDaa5b3061B` |

The previous mUSD deployment (first live trade, 2026-11-30) is archived in
[`deployments/archive/2026-11-musd/`](deployments/archive/2026-11-musd/).

## Layout

```
contracts/
├── src/                        # deployable contracts
│   └── interfaces/             # ERC-8056 interfaces
├── script/
│   ├── DeployEquityMesh.s.sol  # full stack, one chain per run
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
forge test --no-match-path "test/fork/*"          # 48 unit tests, no network
forge test --match-path "test/fork/*" -vv -j 1    # 4 fork scenarios with full cycle logs
```

The fork scenarios print a full cycle: market snapshot → strategy → 8 risk checks → execution → estimated vs actual cost breakdown.
They fork the two L2s only; Ethereum Sepolia runs the same code and is not forked (slow, no new code path).

## Scripts

All prices are in IDR (the quote currency).

```shell
# wallets
forge script script/CheckBalances.s.sol
forge script script/Disburse.s.sol --rpc-url base_sepolia --broadcast

# deploy (dry run first: drop --broadcast; writes deployments/dry-run/)
forge script script/DeployEquityMesh.s.sol --rpc-url base_sepolia --broadcast
forge script script/SmokeTest.s.sol        --rpc-url base_sepolia --broadcast

# oracle heartbeat: only needed with the bot's PRICE_SOURCE=onchain (stale after 1h); ORACLE_PRICE=705 sets a new price
forge script script/RefreshOracle.s.sol --rpc-url base_sepolia --broadcast

# demo: open a +2% gap on Base Sepolia (700 -> 714 IDR), then reset
SHOCK_TARGET=714 forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast
SHOCK_TARGET=700 forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast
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
| Deployed on Base Sepolia, Unichain Sepolia, Sepolia (mMTLA / mIDR) | ✅ Live, smoke-tested 2026-12-03 |
| Deterministic arbitrage cycle (strategy, risk engine, executor) | 🧪 Proven in fork tests |
| TypeScript bot (`../bot`) | ✅ Live: first real cross-chain trade 2026-11-30 on the previous mUSD deployment, net +20.48 mUSD ([architecture §3.5](../docs/ARCHITECTURE.md#35-first-live-trade-2026-11-30)) |
| Reference price: bot reads the TorontoX MTLA API directly; MockOracle is only used by scripts, fork tests and `PRICE_SOURCE=onchain` | ✅ Live (2026-12-03) |
| AI strategy, dashboard | 🛠️ Planned (see [architecture §3](../docs/ARCHITECTURE.md#3-end-to-end-architecture)) |
