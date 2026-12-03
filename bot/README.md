# EquityMesh: Bot

Off-chain arbitrage bot for the EquityMesh pools on Base Sepolia, Unichain Sepolia and Ethereum Sepolia
(TypeScript + [viem](https://viem.sh)). Spec: [`../docs/BOT_SPEC.md`](../docs/BOT_SPEC.md).

> **Status: all 12 phases done.** Full cycle (monitor, baseline strategy, risk engine, executor),
> circuit breaker, `cycles.jsonl` logging and the scheduler; 83 unit tests. First live trade 2026-11-30 on the
> previous mUSD deployment: buy Unichain / sell Base, 3,458.20 mUSD, net +20.48 mUSD
> ([ARCHITECTURE §3.5](../docs/ARCHITECTURE.md#35-first-live-trade-2026-11-30)).
> Since 2026-12-03 the pools are **mMTLA / mIDR** (stock at 700 IDR, quote token with 2 decimals) on three chains.
> The risk engine's reference price comes straight from the TorontoX MTLA API (5-minute SMA, IDR).
> Next: AI strategy (shadow mode) and the dashboard.
> **Sending requires both `DRY_RUN=false` and `--live`.**

## Setup

```shell
npm install        # run at the repo root (npm workspaces); node_modules lives there
```

The commands below run inside `bot/`. From the repo root use `npm run bot`, `npm run bot:once`,
`npm run bot:snapshot`, or `npm run <script> -w bot -- <flags>`.

Secrets and RPC URLs come from `../contracts/.env`. The bot only picks `BOT_PRIVATE_KEY`,
`BASE_SEPOLIA_RPC_URL`, `UNICHAIN_SEPOLIA_RPC_URL` and `SEPOLIA_RPC_URL` from it; other keys are never loaded.
To override bot settings (policy, interval), copy `.env.example` to `bot/.env`.

Token symbols and decimals come from `../contracts/deployments/<chainId>.json`; the bot refuses to start if
they differ between chains or if the decimals are not mIDR 2 / stock 18 (`src/config/assets.ts`).

## Settings (policy)

Amounts are whole quote tokens (IDR) or whole stock tokens. Defaults:

| Key | Default | Meaning |
|---|---|---|
| `MIN_NET_PROFIT` | 15,000 | Minimum estimated net profit per trade |
| `MAX_NOTIONAL` | 450,000,000 | Max quote in per trade (stays under the hook's 500M per-swap limit) |
| `MAX_RETRY_LOSS` | 80,000 | Max accepted loss when retrying a one-sided fill |
| `MAX_DAILY_LOSS` | 400,000 | Realized loss in 24h that opens the circuit breaker |
| `MIN_INVENTORY_QUOTE` | 100,000,000 | Breaker opens if the bot's mIDR on any chain drops below this |
| `MIN_INVENTORY_STOCK` | 150,000 | Same for the stock token |

The old mUSD-era keys (`*_USD`, `MIN_INVENTORY_USD`) are rejected with a message naming the new key.

## Reference price

The risk engine checks each pool against a reference price (freshness + max 10% deviation). By default
(`PRICE_SOURCE=torontox`) the bot reads it every cycle from the TorontoX API
(`https://oracle-1.torontox.id/api/v1/oracle/MTLA`, field `oraclePrice` = 5-minute SMA in IDR):

- The response must be `MTLA` / `IDR` with a positive decimal price; it is converted to 8 decimals with integer math.
- Freshness uses the API's calculation time, limit `MAX_API_PRICE_AGE_SEC` (600 s).
- If the API fails (HTTP error, timeout, bad data) the cycle ends `FAILED` / `PRICE_SOURCE_ERROR` and trades
  nothing. This does not count toward the circuit breaker; the next tick tries again.
- The ETH / IDR price for gas costing still comes from each chain's ETH oracle (the API has no ETH pair).

`PRICE_SOURCE=onchain` uses each chain's `MockOracle` instead (1 h limit, needs `RefreshOracle.s.sol`); use it on
local forks, where the scripts move the on-chain oracle.

Gas per swap assumed before execution is set per chain in `src/config/chains.ts`: 160k on the L2s, 300k on
Ethereum Sepolia (measured ~152k and ~272k; see the contracts README on Sepolia's Amsterdam gas costs).

## Commands

```shell
npm start                              # loop every CYCLE_INTERVAL_SEC (default 15s), dry run
npm run once                           # a single cycle, dry run
DRY_RUN=false npm start -- --live      # loop and SEND transactions (both conditions required)
npm start -- --resume                  # close an open circuit breaker first (operator action)
npm run snapshot                       # read-only market snapshot (add -- --json for raw)
npm test                               # 83 unit tests, no network
npm run typecheck
```

## Live demo run

Run in `../contracts` unless noted. With the default `PRICE_SOURCE=torontox` no oracle refresh is needed.
On Ethereum Sepolia add `--slow --skip-simulation` to every `--broadcast` (see the contracts README).
Keep the shocked price within 10% of the API price, or the risk engine rejects it (`POOL_ORACLE_DEVIATION`).

```shell
npm run snapshot                               # 1. (in bot/) API price present and fresh
SHOCK_TARGET=714 forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast   # 2. open a +2% gap
npm run once                                   # 3. (in bot/) dry run: expect SIMULATED (APPROVED)
DRY_RUN=false npm run once -- --live           # 4. (in bot/) real trade: expect EXECUTED
SHOCK_TARGET=700 forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast   # 5. reset each moved pool
```

## Output

| File | What |
|---|---|
| `logs/cycles.jsonl` | One JSON record per tick (BOT_SPEC §2, `schemaVersion` 2): assets, market, proposal, 8 risk checks, estimated vs actual costs, legs, inventory before/after |
| `state/breaker.json` | Circuit-breaker state (version 2, amounts in mIDR). Survives restarts; only `--resume` closes it. A version 1 (mUSD) file is refused: move it away |
| `state/cycle-in-progress.json` | Exists only during a cycle; if found at startup, a `BOT_RESTARTED_MID_CYCLE` record is written |

## How a cycle works

1. **Monitor:** one-block multicall per chain (pool, hook, oracles, ERC-8056, balances) + live gas + L1 data fee,
   plus the TorontoX API price as the stock reference
   (OP-stack L2s only; 0 on Ethereum Sepolia).
2. **Strategy (`baseline-v1`):** buy on the cheapest venue, sell on the richest (any two of the three). Size
   searched with a local copy of the v4 swap math, then confirmed with 2 live Quoter calls.
3. **Risk engine:** independent re-quote, fresh hook reads, 8 checks (same reason codes as the fork tests);
   gas costed per chain.
4. **Executor:** approval must be < 15s old; fresh quote + on-chain min-out/deadline per leg; **both legs
   simulated before anything is sent**; then both sent at once. One retry for a one-sided fill if the
   loss stays within policy. A timed-out transaction is never resent. Gas limits come from the node.
5. **Breaker:** opens on a partial fill, an unresolved timeout, 3 consecutive execution failures,
   more than `MAX_DAILY_LOSS` (400,000 mIDR) realized loss in 24h, or low inventory. While open the bot only monitors.

## Layout

```
src/
├── config/    env (zod-validated), policy (BOT_SPEC §6), chains (+ swap gas), assets (decimals), deployments loader
├── chain/     minimal ABIs, viem clients (OP-stack L1 fee), quoter, revert decoding
├── math/      bigint ports of PriceMath.sol, v4 swap math, cost model
├── monitor/   one-block multicall per venue -> MarketSnapshot
├── strategy/  Strategy interface (baseline now, AI later) + baseline-v1
├── risk/      risk engine
├── executor/  freshness gate, simulation, concurrent send, receipts, retry
├── breaker/   circuit breaker (persisted)
├── log/       cycles.jsonl record + reader, console report
├── cycle.ts   one tick: snapshot -> strategy -> risk -> executor -> post-trade snapshot
└── cli/       run (scheduler) + snapshot
```

## Testing against local forks (no real transactions)

```shell
anvil --fork-url <base sepolia rpc>     --port 8601
anvil --fork-url <unichain sepolia rpc> --port 8602
anvil --fork-url <sepolia rpc>          --port 8603
BASE_SEPOLIA_RPC_URL=http://127.0.0.1:8601 UNICHAIN_SEPOLIA_RPC_URL=http://127.0.0.1:8602 \
SEPOLIA_RPC_URL=http://127.0.0.1:8603 PRICE_SOURCE=onchain npm run once
```

Environment variables override the `.env` files, so `.env` stays untouched. To open a gap on a fork, run
`PriceShock.s.sol` against the fork URL (`--rpc-url http://127.0.0.1:8603 --broadcast`). Anvil does not mine
while idle: run `cast rpc evm_mine` before a script, or its 5-minute deadline is computed from a stale block.
