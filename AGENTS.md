# AGENTS.md: working context for teammates and coding agents

Read this before changing anything. It explains how the repo fits together, what is live, and the
rules that keep the live deployment and the testnet wallets safe. Details live in the linked READMEs.

## What EquityMesh is

Cross-chain arbitrage of **tokenized US stocks** (NVDA, AAPL, ZM, MSFT, quoted in **mUSDT**, 6 decimals)
across Uniswap v4 pools on several testnets. A custom v4 **hook + router** guards the pools; a
TypeScript **bot** compares pool prices with an oracle price and trades the gap when it is profitable
after costs.

| Chain | Chain id | Status |
|---|---|---|
| Base Sepolia | 84532 | live (hook, router, 4 pools, PriceOracle) |
| Unichain Sepolia | 1301 | live |
| Ethereum Sepolia | 11155111 | live |
| Hedera testnet (SaucerSwap V2) | 296 | live for **NVDA only** (HTS tokens, SaucerSwap V2 pool, no hook; deployed 2026-12-06) |

Addresses: `contracts/deployments/<chainId>.json` (hook, router, stocks, pools) and
`feed/oracles.json` (PriceOracle per chain). Never hard-code addresses; load them through
`packages/core` (`deployments.ts`).

## Repo layout (npm workspaces, TypeScript everywhere)

| Path | What | Docs |
|---|---|---|
| `contracts/` | Foundry: `EquityMeshHook`, `EquityMeshRouter`, mocks (`MockUSDT`, `MockOracle`, `MockStock8056`), deploy/ops scripts in `script/` | [contracts/README.md](contracts/README.md) |
| `bot/` | arbitrage bot: monitor → strategy → risk → executor, DRY_RUN by default; also the noise trader (`src/noise/`, `npm run noise`) | [docs/BOT_SPEC.md](docs/BOT_SPEC.md) |
| `indexer/` | reads swap / pool events from the chains into SQLite | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| `feed/` | launcher for the team price feed ([hafidabid/mock-oracle-multichain](https://github.com/hafidabid/mock-oracle-multichain), pinned commit) that pushes prices to the PriceOracles | [feed/README.md](feed/README.md) |
| `packages/core` | shared price math, units, deployments loader | |
| `packages/db` | SQLite schema, writes and queries (`data/equitymesh.db`) | |
| `dashboard/` | Next.js app: operator UI **and** the read-only JSON API (`dashboard/app/api/*`) | [docs/API.md](docs/API.md) |
| `landing/` | Next.js landing page | |
| `hedera/` | **standalone** package (own lockfile, not a workspace) for the Hedera deploy | [hedera/README.md](hedera/README.md) |
| `deploy/` | server runbook, nginx site, `deploy.sh` (CI/CD target) | [deploy/README.md](deploy/README.md) |
| `Dockerfile`, `docker-compose.yml` | one backend image, 4 services | [deploy/README.md](deploy/README.md) |

Data flow: **feed** pushes oracle prices on-chain and serves them over HTTP → **bot** reads feed +
pools, trades (or simulates) and writes cycles to SQLite → **indexer** writes swaps to the same
SQLite → **api** (dashboard app) serves it all read-only.

## Common commands

```bash
npm ci
npm run typecheck && npm test          # what CI runs (all workspaces)
npm run contracts:build && npm run contracts:test
npm run bot:once                       # one bot cycle (DRY_RUN unless configured otherwise)
npm run indexer:once
npm run dashboard:dev                  # UI + API on localhost
npm run feed:plan                      # read-only check of the feed setup
docker compose up -d --build           # the whole backend locally
```

## Live deployment

- Landing page: **https://equitymesh.projectdeadwood.my.id** (static `landing` container, deployed by
  [.github/workflows/landing.yml](.github/workflows/landing.yml) on every landing change, with rollback)
- Dashboard: **https://app-equitymesh.projectdeadwood.my.id** (the `api` container serves the UI too; deployed by
  backend.yml)
- Public, read-only API: **https://api-equitymesh.projectdeadwood.my.id**
  - `/api/*`: bot status, cycles, swaps, prices, health (see [docs/API.md](docs/API.md))
  - `/api/v1/prices/symbol/NASDAQ/<TICKER>`: live feed prices
  - GET only, CORS `*`, rate limited; everything else returns 404 (the feed admin API is private)
- Runs as Docker Compose (`feed`, `bot`, `noise`, `indexer`, `api`, `landing`) on one shared server, with CPU / memory
  limits per service in `docker-compose.yml` (`api` and `landing` 1 CPU / 2 GB each). The bot is DRY_RUN and the
  noise trader is off unless the server-only `ops.env` switches them on (see "Live bot and noise trader" in
  [deploy/README.md](deploy/README.md)).
- **Control API** ([docs/CONTROL_API.md](docs/CONTROL_API.md)): the minimum net profit and which chains the bot
  trades (pause / focus) can be changed while it runs, by a terminal command or a chat AI, inside hard limits.
  `POST /api/control` works from the server only and needs `CONTROL_TOKEN` from `ops.env` (unset = off).
  Building the chat AI on top of it? Start with [docs/AI_SPEC.md](docs/AI_SPEC.md): it is the requirements list.
- **CI/CD** ([.github/workflows/backend.yml](.github/workflows/backend.yml)): every push to `main`
  that touches the backend runs typecheck + tests, builds `ghcr.io/azkawm/equitymesh-backend:<sha>`,
  and deploys it over SSH with health checks and **automatic rollback**. Docs-only changes do not deploy.
- **ENS** ([docs/ENS.md](docs/ENS.md)): the agents are sub-names of `equitymesh.eth` on Sepolia (ENSv2). The dashboard's
  Agents page and `/api/agents` read them from ENS. With `ENS_STATUS=on` in `ops.env` the bot's wallet updates its own
  `equitymesh.status` record (the only record it may edit). Changing records: `npm run ens:setup` (deployer, feed stopped).
- **Server secrets** ([.github/workflows/server-secrets.yml](.github/workflows/server-secrets.yml)): run by hand,
  copies the repository secret `OPENROUTER_API_KEY` (or `OPENROUTER_MODEL`) into `ops.env` on the server and
  restarts the `api`. Only those two names are accepted by the server. Wallet keys never go into GitHub.
- **Frontend CI** ([.github/workflows/frontend.yml](.github/workflows/frontend.yml)): pull requests and
  pushes to `main` that touch `landing/` or `dashboard/` run lint, typecheck, tests and `next build`
  for both apps. Checks only, no deploy.

## Rules (please follow)

1. **No secrets in git, ever.** Wallet private keys live only in `contracts/.env` (gitignored) on
   the laptop and the server. Don't print, read out, copy or commit `.env` files. The repo is public.
2. **No testnet transactions without the owner's OK**: no `forge script --broadcast`, no
   `feed:deploy`, no LIVE bot (`DRY_RUN=false` / `--live`), no live noise trader (`NOISE_MODE=live`), no Hedera deploy.
3. **Only one price feed may run at a time.** The server's feed is the only pusher. It signs with
   the deployer wallet, so a second feed (e.g. on your laptop) would collide on nonces. Point a local
   bot at the public price API instead. **One sender per wallet**: feed = deployer, bot = bot wallet,
   `noise` service = noise trader wallet. So no `PriceShock.s.sol` while `noise` is live, and keep
   deployer scripts (`AddStock`, `SetPaused`, `Disburse`) rare: a clash makes the feed stop that chain.
4. **Work on a branch, open a PR to `main`.** Merging to `main` deploys the backend automatically,
   so keep `npm run typecheck && npm test` green.
5. TypeScript for all new code. Don't run `npm audit fix --force` (it breaks viem / the Hedera SDK).
6. `docker-compose.yml`, `Dockerfile` and `deploy/` change the production server: review those carefully.
7. The server hosts other projects too. Only touch `/opt/equitymesh` and the EquityMesh nginx site.

## Gotchas

- **Unichain RPC:** the configured provider rejects transactions ("Request exceeds defined
  limit"); use `https://sepolia.unichain.org`. That public RPC sometimes answers "Requested resource
  not found"; the bot skips that cycle, which is harmless.
- **Sepolia RPC:** Infura (in `contracts/.env`) rate-limits bursts and runs out of its daily quota
  (429), which once left the feed stuck on Sepolia for hours. On the server every service uses
  `https://ethereum-sepolia-rpc.publicnode.com` instead (`docker-compose.yml`). Sepolia `forge script`
  broadcasts need `--slow --skip-simulation`.
- **Stuck feed push:** if an RPC fails mid-send, the feed marks the push `UNKNOWN` and stops
  updating that chain. Fix: see "Troubleshooting" in [deploy/README.md](deploy/README.md) (check
  the nonce first, then mark the row `FAILED`).
- **Oracle staleness:** PriceOracle `maxPriceAge` is 3600 s; the feed heartbeat is 10 min (or a 50 bps move).
- **Market hours:** the bot trades only in NYSE regular hours unless `MARKET_HOURS=off` (demos).
- **Hedera:** SaucerSwap's QuoterV2 cannot quote our tokens (it is not associated with them:
  `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`), so quotes are the router swap simulated from the trader
  (`bot/src/chain/saucer.ts`). A swap costs ~0.7 HBAR of gas: keep the bot's Hedera account topped up.
  The noise trader does not push the Hedera pool (it only knows our v4 router).
- **Decimals:** mUSDT 6, EVM stocks 18; Hedera HTS stocks 8 (converted at the boundary in `bot/src/chain/saucer.ts`).
- **Dashboard** imports the EVM deployment JSONs statically; add a new chain's JSON there after it deploys.

## Open work

- A more reliable Unichain Sepolia RPC
- Refresh [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the feed, Docker and CI/CD
- Hackathon submission write-up
