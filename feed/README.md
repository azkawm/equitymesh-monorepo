# EquityMesh price feed

The bot's reference prices come from the team's price feed,
[hafidabid/mock-oracle-multichain](https://github.com/hafidabid/mock-oracle-multichain): an HTTP API
(`GET /api/v1/prices/symbol/NASDAQ/<TICKER>`, what the bot reads every cycle) that also pushes the
prices to a `PriceOracle` contract on each chain (what the indexer and dashboard show).

This folder does not copy that repo. It runs it with EquityMesh's settings and wallets:

- `plan`: read-only checks (wallets, balances, PriceOracle deploy estimate per chain)
- `deploy`: deploys the PriceOracle per chain and records it in `feed/oracles.json` (committed; the indexer reads it)
- `seed`: registers our tickers, chains and stock token addresses in the feed's database, from `contracts/deployments/*.json`
- `start`: runs the feed

Private keys stay in `contracts/.env` only; they are passed to the feed process at start and never
written anywhere else.

## Setup

```bash
# next to this repo (or set FEED_DIR)
git clone https://github.com/hafidabid/mock-oracle-multichain ../mock-oracle-multichain
(cd ../mock-oracle-multichain && npm install && npm run compile)   # Node >= 22.13

npm run feed:plan                                    # read-only
npm run feed:deploy -- --chain 84532 --chain 1301 --chain 11155111   # broadcasts (or --all)
npm run feed:seed                                    # after deploy: tickers + chains + token bindings
npm run feed:start                                   # http://127.0.0.1:3000 (dashboard + API)
```

`feed:seed` before any deploy registers only the tickers: the HTTP API works (the bot can trade on
it) and on-chain pushes start once chains are added by re-running `feed:seed` after `feed:deploy`.

## Wallets and roles

| PriceOracle role | wallet | does |
| --- | --- | --- |
| admin | deployer | pause, max age, signer rotation |
| asset manager | deployer | registers tickers and token addresses (one-off transactions) |
| updater | **deployer** (default; `FEED_UPDATER=bot` or `noise` to change) | pushes prices |

Each wallet has exactly one sender: the feed pushes from the deployer, the bot trades from the bot
wallet and the noise trader swaps from its own. Two processes on one wallet would pick the same nonce
and one transaction would fail (the feed then marks its push `UNKNOWN` and stops that chain).

The updater role is granted per PriceOracle by the admin (deployer). `npm run feed:set-updater` checks
it (read-only); `-- --send` grants it where missing (`setUpdater(wallet, true)`, one transaction per
chain). `feed:start` warns when the wallet is not an updater somewhere. The deployer was added on all
three chains on 2026-12-05 (the bot wallet, the original updater, is still enabled).

## Settings

Defaults (override in `feed/.env` or the shell; see `.env.example`):

| setting | default | meaning |
| --- | --- | --- |
| `HEARTBEAT_MS` | 600000 (10 min) | push on-chain at least this often, even without a move |
| `DEVIATION_THRESHOLD_BPS` | 50 | push early when a price moves this much (below the 2 x 0.30% pool fees of an arb) |
| `POLLING_INTERVAL_MS` | 30000 | how often the feed reads its price source (what the bot sees) |
| `MAX_PRICE_AGE_SECONDS` | 180 | the feed marks a source price stale after this |
| `FEED_ORACLE_MAX_AGE_SEC` | 3600 | PriceOracle `maxPriceAge` (contract, set at deploy; admin can change it) |
| `ALLOW_SIMULATION_ONCHAIN` | true | push simulated prices to the testnets |

The push settings seed the feed's database on its first start only; after that change them in the
feed dashboard (Settings) or with `PATCH /api/v1/settings`. The bot reads the HTTP API, so the push
settings never change trading: they control how often the on-chain price (and the dashboard's
oracle chart) updates. Only the heartbeat matters while prices sit still.

## Prices: simulation

The feed's price source is **simulation**: prices start at each stock's MockOracle price on Base
Sepolia (the pools' starting prices, so no re-pricing is needed) and move only when changed in the
feed dashboard (Sources) or with random movement on (Settings). This keeps the demo working when the
US market is closed (real providers return the last close, which the bot rejects as stale). The
feed also supports Twelve Data / Finnhub (`TWELVE_DATA_API_KEY` / `FINNHUB_API_KEY`). Demos with
simulated prices should say so.

The feed's dashboard login is `admin`; the password, API key and session secret are generated once
into `data/feed-admin.env` (git-ignored) unless set in the environment.
