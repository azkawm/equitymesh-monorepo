# EquityMesh

Cross-chain arbitrage for **tokenized stocks** on Uniswap v4 (Base Sepolia, Unichain Sepolia and Ethereum Sepolia).
The live pools trade **mMTLA** (a mock of the IDX stock MTLA, 700 IDR) against **mIDR** (mock rupiah, 2 decimals like IDRX).

> **Core principle:** AI proposes, a deterministic risk engine validates, and an executor performs only approved actions.
> Today a deterministic baseline strategy sits in the AI's slot; it is what the AI will be measured against.

**First live cross-chain trade (2026-11-30):** buy on Unichain Sepolia, sell on Base Sepolia, 3,458.20 mUSD,
**net +20.48 mUSD**, gap closed from 1.99% to 0.60% (on the previous mUSD deployment; redeployed as mMTLA / mIDR on 2026-12-03). Details: [`docs/ARCHITECTURE.md` §3.5](docs/ARCHITECTURE.md#35-first-live-trade-2026-11-30).

## Repository layout

| Folder | What | Stack |
|---|---|---|
| [`contracts/`](contracts/) | MockIDR, MockStock8056 (ERC-8056), MockOracle, EquityMeshHook, EquityMeshRouter; deploy/demo scripts; unit + fork tests; `deployments/<chainId>.json` | Foundry, Solidity 0.8.26 |
| [`bot/`](bot/) | Off-chain arbitrage bot: monitor, strategy, risk engine, executor, circuit breaker, `logs/cycles.jsonl` | TypeScript, viem, zod, vitest |
| [`landing/`](landing/) | Public landing page with a local agent-demo simulation (`npm run landing:dev`) | Next.js 16, Tailwind CSS 4 |
| [`docs/`](docs/) | [Architecture](docs/ARCHITECTURE.md), [bot spec](docs/BOT_SPEC.md) (log format, failed-leg policy, strategy/AI interface), [project brief](docs/PROJECT_BRIEF.md) | Markdown + Mermaid |
| [`dashboard/`](dashboard/) | Operator web app, UI scaffold on mock data; will read `bot/logs/cycles.jsonl` (`npm run dashboard:dev`) | Next.js 16, Tailwind CSS 4 |

```mermaid
flowchart LR
    BOT["bot/<br/>monitor → strategy → risk → executor"] -->|"buy on the cheapest venue,<br/>sell on the richest"| U["Unichain Sepolia<br/>Router → PoolManager → Hook"]
    BOT --> B["Base Sepolia<br/>Router → PoolManager → Hook"]
    BOT --> S["Ethereum Sepolia<br/>Router → PoolManager → Hook"]
    DEP[("contracts/deployments/*.json")] -.->|"addresses"| BOT
    BOT --> LOG[("bot/logs/cycles.jsonl")] -.-> DASH["dashboard/ (mock UI, not wired yet)"]
```

## Quick start

Requirements: [Foundry](https://book.getfoundry.sh/), Node.js ≥ 20.

```shell
npm install                                   # installs the bot (npm workspaces)
cp contracts/.env.example contracts/.env      # RPC URLs + TESTNET-ONLY keys; never commit .env

npm test                                      # bot unit tests
npm run typecheck
npm run contracts:test                        # contract unit tests (no network)
npm run contracts:test:fork                   # cross-chain arbitrage scenarios on testnet forks

npm run bot:snapshot                          # read-only market snapshot of all three chains
npm run bot:once                              # one cycle, dry run (sends nothing)
```

Sending real transactions needs both `DRY_RUN=false` and `--live`
(`DRY_RUN=false npm run once -w bot -- --live`). The full live demo sequence (oracle refresh, price shock,
dry run, live trade, reset) is in [`bot/README.md`](bot/README.md#live-demo-run).

## Status

| Piece | Status |
|---|---|
| Contracts (mMTLA / mIDR), deployed on Base Sepolia, Unichain Sepolia, Sepolia | ✅ Live (2026-12-03) |
| Deterministic arbitrage cycle in fork tests | 🧪 4 scenarios pass |
| TypeScript bot | ✅ Live, first real trade executed |
| Reference price from the TorontoX MTLA API (bot reads it directly) | ✅ Live (2026-12-03) |
| AI strategy (context-aware go / wait, shadow mode first) | 🛠️ Planned |
| Dashboard | 🛠️ Planned |
