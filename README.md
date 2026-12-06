# EquityMesh

Cross-chain arbitrage for **tokenized US stocks** on Uniswap v4 (Base Sepolia, Unichain Sepolia and Ethereum Sepolia),
with Hedera / SaucerSwap V2 as a fourth venue. The live pools trade **mNVDA, mAAPL, mZM and mMSFT** (mock stocks with
[ERC-8056](https://eips.ethereum.org/EIPS/eip-8056) split support) against **mUSDT**; reference prices come from the
team's multichain price feed.

> **Core principle:** AI proposes, a deterministic risk engine validates, and an executor performs only approved actions.
> Today a deterministic baseline strategy sits in the AI's slot and makes every live trade. An opt-in AI selector
> (`STRATEGY=ai-shadow|ai`, [docs/AI_SELECTOR.md](docs/AI_SELECTOR.md)) is implemented but not yet run with a real model, so no live trade has been chosen by AI.

**Live on four testnets (snapshot 2026-12-06 14:48 UTC):** 296 cross-chain trades, 99.6% went through; the average
gap between the cheapest and the richest pool fell from **3.20% before a trade to 1.07% after**
([`/api/metrics?window=all`](https://api-equitymesh.projectdeadwood.my.id/api/metrics?window=all)). The first one
(2026-12-04): NVDA, bought on Unichain Sepolia and sold on Base Sepolia, gap 2.00% to 1.29%
([record](https://api-equitymesh.projectdeadwood.my.id/api/cycles/7de7b0d7-9956-400b-b85c-d4ae57ca9f4f)). Testnet tokens;
the gaps come from our own noise trader.

**Hackathon:** [`SUBMISSION.md`](SUBMISSION.md) (write-up and prize tracks) · [`FEEDBACK.md`](FEEDBACK.md) (Uniswap
developer feedback) · Uniswap v4 code: [where to look](#uniswap-v4-integration-where-to-look) · [MIT license](LICENSE)

**Live:** landing page **https://equitymesh.projectdeadwood.my.id** · dashboard **https://app-equitymesh.projectdeadwood.my.id** · read-only API **https://api-equitymesh.projectdeadwood.my.id**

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
| [`deploy/`](deploy/) | Server deployment: one backend Docker image ([`Dockerfile`](Dockerfile), [`docker-compose.yml`](docker-compose.yml)) for feed, bot, indexer and API, the landing container, nginx sites, CI/CD deploy script | Docker Compose, nginx |

```mermaid
flowchart LR
    BOT["bot/<br/>monitor → strategy → risk → executor"] -->|"buy on the cheapest venue,<br/>sell on the richest"| U["Unichain Sepolia<br/>Router → PoolManager → Hook"]
    BOT --> B["Base Sepolia<br/>Router → PoolManager → Hook"]
    BOT --> S["Ethereum Sepolia<br/>Router → PoolManager → Hook"]
    BOT -->|"NVDA"| H["Hedera testnet<br/>SaucerSwap V2"]
    FEED["Price feed<br/>HTTP API + PriceOracle"] -->|"reference price"| BOT
    DEP[("contracts/deployments/*.json")] -.->|"addresses"| BOT
    BOT --> DB[("SQLite<br/>data/equitymesh.db")]
    IDX["indexer/<br/>pool, hook, oracle events"] --> DB
    DB --> DASH["dashboard/<br/>UI + read-only API"]
```

## Uniswap v4 integration (where to look)

EquityMesh uses Uniswap v4 directly: our own hook and router on the v4 `PoolManager`, and the v4 periphery `StateView`
and `V4Quoter` for reads. Links point to the lines at commit `efaf2b6`.

| What | Code | Lines |
|---|---|---|
| Hook permissions: `beforeInitialize`, `beforeSwap`, `afterSwap` | [`EquityMeshHook.sol`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshHook.sol#L74-L91) | 74-91 |
| Only the owner (issuer) can create pools that use the hook | [`beforeInitialize`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshHook.sol#L112-L120) | 112-120 |
| Emergency pause for swaps (liquidity can always leave) | [`beforeSwap`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshHook.sol#L122-L130), [`setPaused`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshHook.sol#L97-L100) | 122-130, 97-100 |
| Per-pool max swap size on the amounts actually swapped, tagged `EquityMeshSwap` event | [`afterSwap`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshHook.sol#L132-L144), [`_enforceLimit`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshHook.sol#L146-L154), [`_emitSwap`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshHook.sol#L156-L159) | 132-159 |
| Swap with `minAmountOut` and deadline enforced on-chain | [`EquityMeshRouter.swapExactInputSingle`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshRouter.sol#L72-L90) | 72-90 |
| `unlock` callback: swap, then settle and take | [`unlockCallback`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshRouter.sol#L109-L114), [`_handleSwap`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshRouter.sol#L120-L144), [`_settle` / `_take`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshRouter.sol#L153-L169) | 109-169 |
| Liquidity is owner-only (v4 records positions under the router) | [`modifyLiquidity`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/src/EquityMeshRouter.sol#L94-L105) | 94-105 |
| Hook address mined for its permission flags (CREATE2 salt) | [`HookMiner.sol`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/script/utils/HookMiner.sol), [`DeployEquityMesh.s.sol`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/contracts/script/DeployEquityMesh.s.sol) | |
| Bot: pool state from `StateView.getSlot0` / `getLiquidity` | [`monitor.ts`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/bot/src/monitor/monitor.ts#L38-L39) | 38-39 |
| Bot: quotes from `V4Quoter` (simulated, not a view) | [`quoter.ts`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/bot/src/chain/quoter.ts#L11-L18) | 11-18 |
| Bot: sends `swapExactInputSingle` | [`executor.ts`](https://github.com/azkawm/equitymesh-monorepo/blob/efaf2b6/bot/src/executor/executor.ts#L210) | 210 |

Deployed (one hook and one router per chain; pools for mAAPL, mMSFT, mNVDA, mZM / mUSDT):

| Chain | Hook | Router | PoolManager |
|---|---|---|---|
| Base Sepolia (84532) | `0x46e038d6dED316013FBdedcEf9DFaa483bd5A0c0` | `0x77dfe6e97C566d5866E625dc91521E86cFDb85aB` | `0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408` |
| Unichain Sepolia (1301) | `0x305862529689537E7cC5704Ba5Ee039ac1Ab20C0` | `0xbdD093829336015415BF81d2E6f83c20971a7250` | `0x00B036B58a818B1BC34d502D3fE730Db729e62AC` |
| Ethereum Sepolia (11155111) | `0xA4D4Bb0B58918369A9B478cD74046e60A3CD60C0` | `0xD41707335902eb9a3BfbC9Fee1621DF36e3310b9` | `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543` |

Full addresses (tokens, pools, pool ids): `contracts/deployments/<chainId>.json`.

## Deployments

Live on **Base Sepolia, Unichain Sepolia and Ethereum Sepolia** (2026-12-04): one shared `EquityMeshHook` +
`EquityMeshRouter` per chain and one mStock / mUSDT pool per stock ($500k per side). The team price feed's
`PriceOracle` was added on the same chains on 2026-12-05. Hedera (SaucerSwap V2, NVDA) was deployed on 2026-12-06.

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
| Hedera / SaucerSwap V2 venue (NVDA): HTS tokens, oracles, ERC-8056 companion, pool with $500k per side | ✅ Live (2026-12-06): 11 live trades with a confirmed Hedera leg |
| Indexer + read-only API | ✅ Done |
| Deterministic arbitrage cycle in fork tests | 🧪 4 scenarios pass |
| TypeScript bot | ✅ Live trade executed (2026-12-04); trading LIVE on the server since 2026-12-05 |
| Noise trader (opens 3.5-4.5% gaps, one pool at a time, then waits for the bot) | ✅ Live until 2026-12-10 |
| Control API: change the profit threshold, the minimum gap, pause / focus chains while the bot runs ([docs/CONTROL_API.md](docs/CONTROL_API.md)) | ✅ Built (off until a token is set on the server) |
| Reference price from the team price feed's HTTP API (simulated prices for the demo) | ✅ Integrated (2026-12-05) |
| ENS identities for the agents: `equitymesh.eth` and `bot` / `assistant` / `noise` / `feed` sub-names on Sepolia (ENSv2); the bot publishes its own status record ([docs/ENS.md](docs/ENS.md)) | ✅ Registered (2026-12-06), live at /agents |
| AI chat assistant on the control API, dashboard `/assistant` (OpenRouter, named accounts, confirm-before-change) ([docs/AI_SPEC.md](docs/AI_SPEC.md)) | ✅ Built (off until an OpenRouter key is set on the server) |
| AI strategy: the bot's trade selector (context-aware go / wait, shadow mode first) ([docs/AI_HANDOFF.md](docs/AI_HANDOFF.md)) | 🧪 Implemented, opt-in (`STRATEGY=ai-shadow\|ai`, [docs/AI_SELECTOR.md](docs/AI_SELECTOR.md)); tested with a stub model only, not yet run live |
| Operator dashboard (live mesh of every stock across chains, Markets, Trades, Cycles, Inventory) on the live API | ✅ Live at app-equitymesh.projectdeadwood.my.id |
| Landing page | ✅ Live at equitymesh.projectdeadwood.my.id |
| Backend on the server (Docker) + CI/CD auto-deploy with rollback | ✅ Live |
