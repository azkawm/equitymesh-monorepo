# EquityMesh

Cross-chain arbitrage for **tokenized US stocks** on Uniswap v4 (Base Sepolia, Unichain Sepolia and Ethereum Sepolia),
with Hedera / SaucerSwap V2 as a fourth venue. The live pools trade **mNVDA, mAAPL, mZM and mMSFT** (mock stocks with
[ERC-8056](https://eips.ethereum.org/EIPS/eip-8056) split support) against **mUSDT**; reference prices come from the
team's multichain price feed.

> **Core principle:** AI proposes, a deterministic risk engine validates, and an executor performs only approved actions.
> Today a deterministic baseline strategy sits in the AI's slot; it is what the AI will be measured against.

**First live cross-chain trade (2026-11-30):** buy on Unichain Sepolia, sell on Base Sepolia, 3,458.20 mUSD,
**net +20.48 mUSD**, gap closed from 1.99% to 0.60% (on an earlier single-stock deployment; the current US-stock set was deployed 2026-12-04). Details: [`docs/ARCHITECTURE.md` §3.5](docs/ARCHITECTURE.md#35-first-live-trade-2026-11-30).

## Repository layout

| Folder | What | Stack |
|---|---|---|
| [`contracts/`](contracts/) | MockUSDT, MockStock8056 (ERC-8056), StockUIMultiplier, MockOracle, EquityMeshHook, EquityMeshRouter; deploy/demo scripts; unit + fork tests; `deployments/<chainId>.json` | Foundry, Solidity 0.8.26 |
| [`bot/`](bot/) | Off-chain arbitrage bot: monitor, strategy, risk engine, executor, circuit breaker, `logs/cycles.jsonl` | TypeScript, viem, zod, vitest |
| [`indexer/`](indexer/) | Reads pool, hook, router and oracle events (eth_getLogs) into the shared SQLite database | TypeScript, viem |
| [`feed/`](feed/) | Runs the team price feed ([hafidabid/mock-oracle-multichain](https://github.com/hafidabid/mock-oracle-multichain)) with our wallets: PriceOracle deploys, seeding, launcher | TypeScript |
| [`hedera/`](hedera/) | Hedera testnet deploy: HTS tokens, oracles, ERC-8056 companion, SaucerSwap V2 pool (standalone package) | TypeScript, Hedera SDK |
| [`packages/`](packages/) | `core` (price maths, deployment loader) and `db` (SQLite schema and queries), shared by bot, indexer and dashboard | TypeScript |
| [`landing/`](landing/) | Public landing page with a local agent-demo simulation (`npm run landing:dev`) | Next.js 16, Tailwind CSS 4 |
| [`docs/`](docs/) | [Architecture](docs/ARCHITECTURE.md), [bot spec](docs/BOT_SPEC.md) (log format, failed-leg policy, strategy/AI interface), [project brief](docs/PROJECT_BRIEF.md) | Markdown + Mermaid |
| [`dashboard/`](dashboard/) | Operator web app + the read-only API (`/api/*`, [docs](docs/API.md)) over the shared database (`npm run dashboard:dev`) | Next.js 16, Tailwind CSS 4 |
| [`deploy/`](deploy/) | Backend deployment: one Docker image ([`Dockerfile`](Dockerfile), [`docker-compose.yml`](docker-compose.yml)) for feed, bot, indexer and API; nginx site for the public API | Docker Compose, nginx |

```mermaid
flowchart LR
    BOT["bot/<br/>monitor → strategy → risk → executor"] -->|"buy on the cheapest venue,<br/>sell on the richest"| U["Unichain Sepolia<br/>Router → PoolManager → Hook"]
    BOT --> B["Base Sepolia<br/>Router → PoolManager → Hook"]
    BOT --> S["Ethereum Sepolia<br/>Router → PoolManager → Hook"]
    BOT -.->|"Hedera (pending)"| H["Hedera testnet<br/>SaucerSwap V2"]
    FEED["Price feed<br/>HTTP API + PriceOracle"] -->|"reference price"| BOT
    DEP[("contracts/deployments/*.json")] -.->|"addresses"| BOT
    BOT --> DB[("SQLite<br/>data/equitymesh.db")]
    IDX["indexer/<br/>pool, hook, oracle events"] --> DB
    DB --> DASH["dashboard/<br/>UI + read-only API"]
```

## Deployments

Live on **Base Sepolia, Unichain Sepolia and Ethereum Sepolia** (2026-12-04): one shared `EquityMeshHook` +
`EquityMeshRouter` per chain and one mStock / mUSDT pool per stock ($500k per side). The team price feed's
`PriceOracle` was added on the same chains on 2026-12-05. Hedera (SaucerSwap V2, NVDA) is built and waiting for HBAR.

| What | How it is deployed | Addresses |
|---|---|---|
| Hook, router, tokens, MockOracles, pools | Foundry: `DeployEquityMesh` + `AddStock` | [`contracts/README.md`](contracts/README.md#live-deployments), `contracts/deployments/<chainId>.json` |
| Price feed `PriceOracle` | `npm run feed:deploy` ([`feed/README.md`](feed/README.md)) | [`contracts/README.md`](contracts/README.md#price-feed-priceoracle-2026-12-05), `feed/oracles.json` |
| Hedera venue | `hedera/` script ([`hedera/README.md`](hedera/README.md)) | `contracts/deployments/296.json` (after deploy) |

Step-by-step commands for each: [`contracts/README.md` → How to deploy](contracts/README.md#how-to-deploy).

## Quick start

Requirements: [Foundry](https://book.getfoundry.sh/), Node.js ≥ 20.

```shell
npm install                                   # installs every workspace (bot, indexer, feed, dashboard, ...)
cp contracts/.env.example contracts/.env      # RPC URLs + TESTNET-ONLY keys; never commit .env

npm test                                      # unit tests of every workspace
npm run typecheck
npm run contracts:test                        # contract unit tests (no network)
npm run contracts:test:fork                   # cross-chain arbitrage scenarios on testnet forks

npm run bot:snapshot                          # read-only market snapshot of all three chains
npm run bot:once                              # one cycle, dry run (sends nothing)
```

**Public API:** `https://api-equitymesh.projectdeadwood.my.id/api/*` (read-only, [docs](docs/API.md)) and live prices at
`https://api-equitymesh.projectdeadwood.my.id/api/v1/prices/symbol/NASDAQ/<TICKER>`. Deployment: [`deploy/README.md`](deploy/README.md).

Sending real transactions needs both `DRY_RUN=false` and `--live`
(`DRY_RUN=false npm run once -w bot -- --live`). The full live demo sequence (oracle refresh, price shock,
dry run, live trade, reset) is in [`bot/README.md`](bot/README.md#live-demo-run).

## Status

| Piece | Status |
|---|---|
| Contracts (4 stocks / mUSDT), deployed on Base Sepolia, Unichain Sepolia, Sepolia | ✅ Live (2026-12-04) |
| Price feed PriceOracle on the same chains | ✅ Deployed (2026-12-05) |
| Hedera / SaucerSwap V2 venue (NVDA) | 🛠️ Code ready, deploy pending (HBAR) |
| Indexer + read-only API | ✅ Done |
| Deterministic arbitrage cycle in fork tests | 🧪 4 scenarios pass |
| TypeScript bot | ✅ Live, first real trade executed |
| Reference price from the team price feed's HTTP API (simulated prices for the demo) | ✅ Integrated (2026-12-05) |
| AI strategy (context-aware go / wait, shadow mode first) | 🛠️ Planned |
| Operator dashboard (Overview, Markets, Trades, Cycles, Inventory) on the live API | ✅ Done, hosting pending |
