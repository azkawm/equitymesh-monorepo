# EquityMesh: Bot

Off-chain arbitrage bot for the EquityMesh pools on Base Sepolia, Unichain Sepolia and Ethereum Sepolia
(TypeScript + [viem](https://viem.sh)), with Hedera / SaucerSwap V2 as an optional fourth venue.
Spec: [`../docs/BOT_SPEC.md`](../docs/BOT_SPEC.md).

> **Status:** full cycle (monitor, baseline strategy, risk engine, executor), circuit breaker, US market hours,
> logging to `cycles.jsonl` + SQLite, scheduler; 119 unit tests. It trades four stocks (**NVDA, AAPL, ZM, MSFT**)
> against **mUSDT** and picks the stock with the best net each cycle. Reference prices come from the team price
> feed. Live trade on 2026-12-04: NVDA, buy Unichain / sell Base, 1,729.08 mUSDT, **net +10.23 mUSDT**, gap
> 2.00% → 1.29%. On the server it runs in DRY_RUN.
> **Sending requires both `DRY_RUN=false` and `--live`.**

## Setup

```shell
npm install        # run at the repo root (npm workspaces); node_modules lives there
```

The commands below run inside `bot/`. From the repo root use `npm run bot`, `npm run bot:once`,
`npm run bot:snapshot`, or `npm run <script> -w bot -- <flags>`.

Secrets and RPC URLs come from `../contracts/.env`. The bot only picks `BOT_PRIVATE_KEY`,
`BASE_SEPOLIA_RPC_URL`, `UNICHAIN_SEPOLIA_RPC_URL`, `SEPOLIA_RPC_URL` and `HEDERA_TESTNET_RPC_URL` from it;
other keys are never loaded. To override bot settings (policy, interval), copy `.env.example` to `bot/.env`
(precedence: shell environment > `bot/.env` > `contracts/.env`).

Stocks, token symbols and decimals come from `../contracts/deployments/<chainId>.json`; the bot refuses to start
if the quote token is not 6 decimals (mUSDT) or a stock is not 18 decimals (`src/config/assets.ts`).
`STOCKS=NVDA,AAPL` limits trading to some tickers. Hedera joins only when `deployments/296.json` exists.

## Settings (policy)

Amounts are whole mUSDT (USD). Defaults (`src/config/env.ts`):

| Key | Default | Meaning |
|---|---|---|
| `MIN_NET_PROFIT` | 1 | Minimum estimated net profit per trade |
| `MAX_NOTIONAL` | 20,000 | Max mUSDT in per trade (stays under the hook's 25,000 mUSDT per-swap limit) |
| `MAX_RETRY_LOSS` | 5 | Max accepted loss when retrying a one-sided fill |
| `MAX_DAILY_LOSS` | 25 | Realized loss in 24h that opens the circuit breaker |
| `MIN_INVENTORY_QUOTE` | 10,000 | Breaker opens if the bot's mUSDT on any chain drops below this |
| `MIN_INVENTORY_STOCK_VALUE` | 10,000 | Same for each stock's balance, valued at the reference price |
| `MARKET_HOURS` | `enforce` | Trade only in the NYSE regular session; `off` for demos outside US hours |
| `CYCLE_INTERVAL_SEC` | 15 | Loop interval |

## Reference price

The risk engine checks each pool against a reference price (freshness + max 10% deviation). By default
(`PRICE_SOURCE=api`, `PRICE_API_FORMAT=equity-oracle`) the bot reads it every cycle per stock from the team price
feed: `GET <PRICE_API_BASE_URL>/api/v1/prices/symbol/NASDAQ/<TICKER>` (default base `http://127.0.0.1:3000`;
format in [`../docs/PRICE_API.md`](../docs/PRICE_API.md)).

- Freshness limit `MAX_API_PRICE_AGE_SEC` (600 s).
- If the API fails for a stock (HTTP error, timeout, bad data), that stock is skipped this cycle and nothing is
  traded on it. This does not count toward the circuit breaker; the next tick tries again.
- The ETH / USD price for gas costing comes from each chain's ETH oracle.
- Without the feed: `npm run price-stub` and `PRICE_API_BASE_URL=http://127.0.0.1:8787`.

`PRICE_SOURCE=onchain` uses each chain's `MockOracle` instead (1 h limit, needs `RefreshOracle.s.sol`); use it on
local forks, where the scripts move the on-chain oracle.

Gas per swap assumed before execution is set per chain in `src/config/chains.ts`: 160k on the L2s, 300k on
Ethereum Sepolia, 400k on Hedera (measured ~152k on the L2s).

## Commands

```shell
npm start                              # loop every CYCLE_INTERVAL_SEC (default 15s), dry run
npm run once                           # a single cycle, dry run
DRY_RUN=false npm start -- --live      # loop and SEND transactions (both conditions required)
npm start -- --resume                  # close an open circuit breaker first (operator action)
npm run snapshot                       # read-only market snapshot (add -- --json for raw)
npm test                               # 119 unit tests, no network
npm run typecheck
```

## Live demo run

Run in `../contracts` unless noted. On Ethereum Sepolia add `--slow --skip-simulation` to every `--broadcast`
(see the contracts README). Keep the shocked price within 10% of the feed price, or the risk engine rejects it
(`POOL_ORACLE_DEVIATION`). Use `MARKET_HOURS=off` outside the NYSE session.

```shell
npm run snapshot                                     # 1. (in bot/) feed price present and fresh for every stock
STOCK=NVDA SHOCK_TARGET=<price × 1.02> forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast   # 2. open a +2% gap
MARKET_HOURS=off npm run once                        # 3. (in bot/) dry run: expect SIMULATED (APPROVED)
MARKET_HOURS=off DRY_RUN=false npm run once -- --live  # 4. (in bot/) real trade: expect EXECUTED
STOCK=NVDA SHOCK_TARGET=<feed price> forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast   # 5. reset each moved pool
```

On the server the bot runs in Docker; a one-off live cycle there is in [`../deploy/README.md`](../deploy/README.md).

## Noise trader

`src/cli/noise.ts` makes the gaps automatically, taking turns with the bot (`src/noise/cycle.ts`):

1. swap one random stock's pool on the next chain (Base → Unichain → Sepolia → ...) to 3.5-4.5% above
   or below the feed price, from the **noise trader wallet** (`NOISE_TRADER_PRIVATE_KEY`; it never
   loads the bot's key)
2. wait until the bot closed that stock's gap across chains (< 1%), at most 10 min
3. pause 3-10 min (random), then the next chain

Targets are relative to the feed price, so pools stay inside that band. Sizes come from the pool's
liquidity (as in `PriceShock.s.sol`), capped by the hook limits and the wallet's balance.

```shell
NOISE_MODE=dry npm run noise -- --once      # one simulated push per chain, sends nothing
NOISE_MODE=live NOISE_UNTIL=2026-12-10T23:59:59+07:00 npm run noise   # sends swaps until then
```

`NOISE_MODE` defaults to `off` (idle). Other settings (pause, push size, wait for the bot, gas cap, chains, stocks):
`src/noise/config.ts`. On the server it is the `noise` service, switched on in `ops.env`
([`../deploy/README.md`](../deploy/README.md)). Don't run `PriceShock.s.sol` while it is live (same wallet).

## Output

| File | What |
|---|---|
| `logs/cycles.jsonl` | One JSON record per tick (BOT_SPEC §2, `schemaVersion` 3): assets, per-stock markets, proposal, 8 risk checks, estimated vs actual costs, legs, inventory before/after. Also written to SQLite (`packages/db`) for the API |
| `state/breaker.json` | Circuit-breaker state. Survives restarts; only `--resume` closes it |
| `state/cycle-in-progress.json` | Exists only during a cycle; if found at startup, a `BOT_RESTARTED_MID_CYCLE` record is written |

## How a cycle works

1. **Monitor:** one-block multicall per chain and stock (pool, hook, oracles, ERC-8056, balances) + live gas +
   L1 data fee (OP-stack L2s only; 0 on Ethereum Sepolia), plus the feed price per stock as the reference.
2. **Session:** with `MARKET_HOURS=enforce`, outside the NYSE regular session the cycle ends here
   (`NO_ACTION` / `MARKET_CLOSED`), so the market is still recorded.
3. **Strategy (`baseline-v1`):** per stock, buy on the cheapest venue, sell on the richest (any two venues); the
   stock with the best quoted net wins. Size searched with a local copy of the v4 swap math, then confirmed with
   2 live Quoter calls.
4. **Risk engine:** independent re-quote, fresh hook reads, 8 checks (same reason codes as the fork tests);
   gas costed per chain.
5. **Executor:** approval must be < 15s old; fresh quote + on-chain min-out/deadline per leg; **both legs
   simulated before anything is sent**; then both sent at once. One retry for a one-sided fill if the
   loss stays within policy. A timed-out transaction is never resent. Gas limits come from the node.
6. **Breaker:** opens on a partial fill, an unresolved timeout, 3 consecutive execution failures,
   more than `MAX_DAILY_LOSS` (25 mUSDT) realized loss in 24h, or low inventory. While open the bot only monitors.

## Layout

```
src/
├── config/    env (zod-validated), policy (BOT_SPEC §6), chains (+ swap gas), assets (decimals), deployments loader
├── chain/     minimal ABIs, viem clients (OP-stack L1 fee), quoter, revert decoding, SaucerSwap V2 venue (Hedera)
├── market/    US market calendar (NYSE regular hours, holidays)
├── math/      bigint ports of PriceMath.sol, v4 swap math, cost model
├── price/     price API client (team feed format)
├── monitor/   one-block multicall per venue -> MarketSnapshot
├── strategy/  Strategy interface (baseline now, AI later) + baseline-v1
├── risk/      risk engine
├── executor/  freshness gate, simulation, concurrent send, receipts, retry
├── breaker/   circuit breaker (persisted)
├── log/       cycles.jsonl record + reader, SQLite sink, console report
├── cycle.ts   one tick: snapshot -> strategy -> risk -> executor -> post-trade snapshot
└── cli/       run (scheduler), snapshot, price stub
```

## Testing against local forks (no real transactions)

```shell
anvil --fork-url <base sepolia rpc>     --port 8601
anvil --fork-url <unichain sepolia rpc> --port 8602
anvil --fork-url <sepolia rpc>          --port 8603
BASE_SEPOLIA_RPC_URL=http://127.0.0.1:8601 UNICHAIN_SEPOLIA_RPC_URL=http://127.0.0.1:8602 \
SEPOLIA_RPC_URL=http://127.0.0.1:8603 PRICE_SOURCE=onchain MARKET_HOURS=off npm run once
```

Environment variables override the `.env` files, so `.env` stays untouched. To open a gap on a fork, run
`PriceShock.s.sol` against the fork URL (`--rpc-url http://127.0.0.1:8603 --broadcast`). Anvil does not mine
while idle: run `cast rpc evm_mine` before a script, or its deadline is computed from a stale block.
