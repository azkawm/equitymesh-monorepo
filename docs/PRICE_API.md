# Price API (reference price for the bot)

The bot reads one reference price per stock per cycle over HTTP. The risk engine uses it for the
freshness check and the pool-vs-reference deviation check. Trades are decided on live pool prices;
the reference price only guards them.

Default source: the team price feed, **equity-oracle**
([hafidabid/mock-oracle-multichain](https://github.com/hafidabid/mock-oracle-multichain)), running on the
same machine as the bot. The older TorontoX format is still supported (`PRICE_API_FORMAT=torontox`).

| Setting (bot/.env) | Default | Meaning |
|---|---|---|
| `PRICE_SOURCE` | `api` | `api` = this HTTP API; `onchain` = each chain's MockOracle (rehearsals) |
| `PRICE_API_FORMAT` | `equity-oracle` | `equity-oracle` or `torontox` |
| `PRICE_API_BASE_URL` | `http://127.0.0.1:3000` (equity-oracle) / local stub (torontox) | Server root |
| `PRICE_API_EXCHANGE` | `NASDAQ` | Exchange part of the feed's asset id (NVDA, AAPL, ZM, MSFT are all NASDAQ) |
| `MAX_API_PRICE_AGE_SEC` | `600` | A price observed longer ago than this fails the freshness check |

## equity-oracle (default)

```
GET <PRICE_API_BASE_URL>/api/v1/prices/symbol/NASDAQ/<TICKER>
```

```json
{
  "snapshot_id": 2, "asset_id": "0x8568…0eb1",
  "price": "18000000000", "price_usd": "180.00000000",
  "observed_at": 1796392368, "market_open": 1, "stale": false,
  "source": "twelve_data", "created_at": 1796392368,
  "symbol": "NVDA", "exchange": "NASDAQ", "name": "NVIDIA", "active": 1
}
```

| Field | Used | Rule |
|---|---|---|
| `symbol`, `exchange` | yes | Must equal the requested ticker and exchange |
| `price` | yes | USD with 8 decimals as an **integer string**, > 0 |
| `observed_at` | yes | Provider observation time, **unix seconds**. Freshness is measured from here |
| `active` | yes | `0` = stock disabled in the feed: skipped |
| `source` | log only | Shown in snapshots and the cycle log (`oracle.provider`), so simulated prices are visible |
| `market_open` | **no** | Not reliable (always `0` with Finnhub). The bot's NYSE calendar decides (`MARKET_HOURS`) |
| others | no | Ignored |

The feed returns the latest **source observation**. When its provider fails it keeps returning the
last one, which becomes stale and fails the bot's freshness check. Unknown stock: HTTP 404
`{"error":"Price not available"}`. Either way the bot skips **that stock** for the cycle
(`PRICE_SOURCE_ERROR`); other stocks keep trading.

Verified 2026-12-04: the feed (commit e9973ed) in simulation mode on `127.0.0.1`, bot snapshot of the
12 testnet pools (4 stocks x 3 chains) read all four prices through this path.

### Notes for the feed (review of commit e9973ed)

1. **Twelve Data `observed_at` (please check first).** The provider uses Twelve Data's `timestamp` as
   the observation time. On `/quote` this is likely the start of the current bar (the day by default),
   not the last trade. If so, every price looks hours old: on-chain `getPrice()` reverts `StalePrice`
   and the bot never trades. Fix: use `last_quote_at`, or request `interval=1min`. Check against a real response.
2. **Finnhub `market_open` is always false**, so on-chain `getPrice()` always reverts `MarketClosed`
   with Finnhub; only `getPriceData()` works. Fine for the bot (HTTP + own calendar).
3. **`UNKNOWN` push status blocks a chain until a manual DB fix.** RPC timeout is 10 s with no retry.
   Sepolia's public RPC drops requests often. Suggest retries and nonce-based recovery.
4. **One bad asset reverts the whole `updatePrices` batch** (inactive or out-of-order observation), so
   all prices on that chain stop updating. The backend pre-checks, so it is rare.
5. **Use a dedicated updater wallet**, never the bot's key (nonce collisions).

## torontox (alternative)

```
GET <PRICE_API_BASE_URL>/<TICKER>
{"baseAsset":"NVDA","quoteAsset":"USD","oraclePrice":"180.0000000000","oracleCalculationTime":1796242800000, ...}
```

`baseAsset`/`quoteAsset` must match the ticker and `PRICE_API_QUOTE`; `oraclePrice` is a decimal
**string** (up to 8 decimals used); `oracleCalculationTime` is unix **milliseconds**.

## Testing without the feed

`npm run bot:price-stub` serves both formats on `127.0.0.1:8787` from `bot/price-stub.json`
(falls back to `price-stub.example.json`), re-read on every request:

- equity-oracle: `PRICE_API_BASE_URL=http://127.0.0.1:8787`
- torontox: `PRICE_API_FORMAT=torontox` (default base URL)
