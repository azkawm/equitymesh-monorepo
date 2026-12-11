# EquityMesh read-only API (for the dashboard)

Served by the dashboard's Next.js app (`dashboard/`, route handlers under `dashboard/app/api`). Read-only, no login: it
only reads the SQLite database the bot and the indexer write. The one exception is `POST /api/control`
([CONTROL_API.md](CONTROL_API.md)): server-only, behind a token, and it writes nothing but the control settings. The dashboard pages live in
the same app, so calls are same-origin: `fetch("/api/markets")`. Server components can also skip HTTP
and call the same queries directly: `import { listCycles } from "@equitymesh/db"` (that is what the
routes do; see `dashboard/app/api` and `dashboard/lib/server`).

```bash
npm run dashboard:dev     # http://localhost:3001/app (hot reload)
npm run dashboard:build && npm run dashboard:start
```

Data appears once the bot has run (`npm run bot`, or `npm run bot:once`). The database is
`<repo>/data/equitymesh.db` unless `DATABASE_URL` is set (`dashboard/.env.example`).

## Conventions

| Kind | Format | Example | Display |
|---|---|---|---|
| Quote amounts (mUSDT, USD) | integer string, **6 decimals** | `"33289738"` | 33.289738 USD |
| Stock amounts (mNVDA, ...) | integer string, **18 decimals** | `"555555555555555555555"` | 555.5556 mNVDA |
| ETH amounts | integer string in wei, 18 decimals | `"19981105233951749"` | 0.019981 ETH |
| Prices (`*PriceE8`, `priceE8`) | integer string, **8 decimals**, USD per token | `"18000000000"` | 180.00 USD |
| Basis points (`*Bps`) | number, 1 bp = 0.01% | `408` | 4.08% |
| Times | ISO-8601 UTC strings | `"2026-12-04T14:02:22.675Z"` | |

Amounts are strings so nothing loses precision in JavaScript. Format with integer math, or with
`Number(x) / 1e6` for display only (fine for USD amounts).

Errors: `{ "error": "message" }` with HTTP 400 (bad query parameter), 404 (unknown id) or 500.

Lists are newest first. Pagination: pass the response's `nextBefore` as `?before=`; `nextBefore`
is `null` on the last page.

Chains: `84532` Base Sepolia, `1301` Unichain Sepolia, `11155111` Sepolia, `296` Hedera testnet (later).

## Endpoints

### `GET /api/health`
Is the bot producing cycles? `alive` is false when the last cycle finished more than
`BOT_STALE_SEC` (default 120 s) ago.
```json
{ "ok": true, "bot": { "alive": true, "lastCycleAt": "…", "lastCycleAgeSec": 9, "staleAfterSec": 120, "breakerOpen": false } }
```

### `GET /api/status`
Header bar: mode (`LIVE` / `DRY_RUN`), stocks and venues, US market session, circuit breaker, last cycle.
```json
{
  "mode": "LIVE", "strategy": "baseline-v1",
  "session": { "state": "OPEN", "reason": "REGULAR_HOURS" },
  "breakerOpen": false, "cycleCount": 1234, "firstCycleAt": "…",
  "lastCycle": { "...": "same shape as /api/cycles items" },
  "stocks": [{ "ticker": "NVDA", "stockSymbol": "mNVDA", "chainIds": [84532, 1301, 11155111] }],
  "chains": [{ "chainId": 84532, "name": "Base Sepolia" }],
  "priceSource": { "source": "api", "provider": "twelve_data" }
}
```
`session.reason`: `REGULAR_HOURS`, `WEEKEND`, `HOLIDAY`, `BEFORE_OPEN`, `AFTER_CLOSE`, `OUTSIDE_CALENDAR`.

### `GET /api/markets`
Live board: one item per stock, as the bot saw it in its latest cycle.
```json
{ "items": [{
  "ticker": "NVDA", "updatedAt": "…", "cycleId": "…",
  "view": {
    "ticker": "NVDA", "stockSymbol": "mNVDA", "takenAt": "…",
    "gapBps": 200, "cheapestChainId": 1301, "richestChainId": 84532, "priceError": null,
    "reference": { "stockPriceE8": "18000000000", "ethPriceE8": "300000000000", "updatedAt": "…", "ageSec": 26, "source": "api", "provider": "twelve_data" },
    "venues": [{
      "chainId": 84532, "name": "Base Sepolia", "blockNumber": 67355376, "poolId": "0x…",
      "midPriceE8": "18360000000", "deviationBps": 200, "paused": false, "lpFee": 3000,
      "liquidity": "…", "maxQuotePerSwap": "25000000000", "maxStockPerSwap": "…", "gasPriceWei": "…",
      "bot": { "quote": "400000000000", "stock": "555555555555555555555", "eth": "19972910804328732" }
    }],
    "errors": []
  }
}] }
```
`gapBps` = (richest − cheapest) / cheapest across venues; round-trip LP fees are 60 bps, so a gap
above that is a potential opportunity. `deviationBps` = pool vs reference price. `priceError` set =
the price API failed for this stock (it trades nothing until it recovers). `lpFee` 3000 = 0.30%.

### `GET /api/metrics?window=24h&ticker=&mode=`
`window`: `1h`, `24h` (default), `7d`, `30d`, `all`. Optional `ticker`, `mode` (`LIVE` / `DRY_RUN`).
```json
{
  "window": "24h", "since": "…", "cycles": 5760,
  "byOutcome": { "NO_ACTION": 5700, "EXECUTED": 40, "SIMULATED": 0, "FAILED": 2 },
  "noActionByReason": { "NO_GROSS_EDGE": 3000, "MARKET_CLOSED": 2600 },
  "opportunities": 60, "approved": 42, "rejected": 18,
  "rejectionsByReason": { "NET_PROFIT_BELOW_MINIMUM": 15 },
  "execution": { "attempted": 42, "executed": 40, "partial": 1, "failed": 1, "successRate": 0.952, "simulated": 0 },
  "pnl": { "trades": 40, "estimatedNet": "812000000", "actualNet": "815300000" },
  "latency": { "avgDecisionMs": 410, "maxDecisionMs": 2900 },
  "gap": { "avgBeforeBps": 180, "avgAfterBps": 60 },
  "perStock": [{ "ticker": "NVDA", "evaluations": 5760, "opportunities": 20, "trades": 14, "actualNet": "301000000", "lastGapBps": 12 }]
}
```
`opportunities` = cycles where the strategy proposed a trade; `approved` / `rejected` = risk engine
verdicts; `execution` counts LIVE cycles that sent swaps; `pnl` sums LIVE executed trades
(estimated before sending vs realized from receipts); `latency` = detection-to-decision time.

### `GET /api/trades?ticker=&mode=&before=&limit=50`
Cycles that sent swaps (`LIVE`) or simulated them (`DRY_RUN`), with both legs.
```json
{ "items": [{
  "cycleId": "…", "startedAt": "…", "mode": "LIVE", "outcome": "EXECUTED", "ticker": "AAPL",
  "buyChainId": 1301, "sellChainId": 84532, "quoteIn": "3020140000",
  "estimatedNet": "33170000", "actualNet": "33289738", "gapBps": 309, "gapAfterBps": 60,
  "legs": [{
    "side": "BUY", "attempt": 1, "chainId": 1301, "chainName": "Unichain Sepolia", "status": "CONFIRMED",
    "txHash": "0x…", "explorerUrl": "https://sepolia.uniscan.xyz/tx/0x…",
    "amountIn": "3020140000", "amountOut": "13414500000000000000", "minAmountOut": "…", "quotedAmountOut": "…",
    "gasUsed": 151701, "blockNumber": 123, "revertReason": null
  }]
}], "nextBefore": null }
```
BUY legs: `amountIn` is mUSDT, `amountOut` is stock. SELL legs: the reverse.

### `GET /api/cycles?ticker=&outcome=&mode=&before=&limit=50`
Every cycle (a cycle runs every 15 s). Same fields as a trade, without `legs`, plus `reasonCode`,
`session`, `proposalAction`, `approved`, `timings`, `breakerOpen`, `errorCount`.
`outcome`: `EXECUTED`, `PARTIAL`, `FAILED`, `NO_ACTION`, `SIMULATED`, `REJECTED`, `STALE`, `WAIT`, `SKIPPED`, `HALTED`, `TIMEOUT` (every value the bot logs, `docs/BOT_SPEC.md` §5).

### `GET /api/cycles/:cycleId`
The full cycle record exactly as the bot logged it (docs/BOT_SPEC.md section 2): risk checks with
pass/fail details, cost breakdown (estimated vs actual), per-venue prices, inventory before/after.
Use it for a "cycle detail" drawer.

### `GET /api/inventory`
Bot balances per chain from the latest cycle, valued in USD at the reference prices.
```json
{
  "cycleId": "…", "at": "…", "phase": "before", "total": "2400179700000",
  "chains": [{
    "chainId": 1301, "quote": "400000000000", "ethWei": "19981105233951749", "ethValue": "59943315",
    "stocks": [{ "ticker": "NVDA", "balance": "555555555555555555555", "priceE8": "18000000000", "value": "99999999999" }],
    "total": "800059943312"
  }]
}
```
`phase` is `after` when the latest cycle traded (balances re-read after the swaps).

### `GET /api/prices/reference?ticker=NVDA&from=&to=&limit=500`
Reference price history for one stock (each distinct price-API observation the bot used), oldest
first, for charts. `from` / `to`: ISO time or unix ms.
```json
{ "ticker": "NVDA", "items": [{ "observedAt": "…", "priceE8": "18000000000", "source": "api", "provider": "twelve_data" }] }
```
Pool prices per chain: `/api/prices/pools` below.

### Chain data (from the indexer)

These need the indexer running (`npm run indexer`, see [indexer/README.md](../indexer/README.md)).
They cover every swap on our pools, not only the bot's: the noise trader and anyone else too.

### `GET /api/prices/pools?ticker=NVDA&window=24h&interval=`
Pool price candles per chain (OHLC, 8 decimals) for a price chart. Built from each pool's starting
price and the price after every swap. A pool price holds until the next swap, so quiet buckets
repeat the last close (`swaps: 0`). `window`: `1h`, `24h`, `7d`, `30d`, `all` (from pool creation),
or `from` / `to`. `interval`: `1m`, `5m`, `15m`, `1h`, `4h`, `1d`; the default keeps it to ~300
candles. More than 2000 candles is a 400.
```json
{
  "ticker": "NVDA", "interval": "5m", "from": "…", "to": "…",
  "chains": [{
    "chainId": 84532, "name": "Base Sepolia",
    "candles": [{ "t": "2026-12-04T14:00:00.000Z", "open": "18000000000", "high": "18100000000", "low": "18000000000", "close": "18050000000", "swaps": 2 }]
  }]
}
```

### `GET /api/prices/gap?ticker=NVDA&window=24h&interval=`
The cross-chain gap over time (what the bot trades on), sampled at the end of each bucket from
every chain's last pool price. Same parameters as `/api/prices/pools`.
```json
{ "ticker": "NVDA", "interval": "5m", "from": "…", "to": "…",
  "items": [{ "t": "…", "gapBps": 83, "cheapestChainId": 84532, "richestChainId": 1301,
              "prices": { "84532": "18050000000", "1301": "18200000000", "11155111": "18100000000" } }] }
```

### `GET /api/prices/oracle?ticker=NVDA&chainId=&kind=&from=&to=&limit=500`
On-chain oracle updates, oldest first. `ticker=ETH` gives the ETH/USD oracle. `kind`: `mock-stock`
(our MockOracle per stock), `mock-eth`, or `feed` (the team price feed's PriceOracle, once deployed).
```json
{ "ticker": "NVDA", "items": [{ "chainId": 84532, "time": "…", "oracle": "0x…", "kind": "feed", "ticker": "NVDA",
  "priceE8": "18012500000", "observedAt": "…", "marketOpen": true, "txHash": "0x…" }] }
```
`observedAt` is when the feed saw the price (feed) or the oracle's `updatedAt` (mock). `marketOpen`
is `null` for the mock oracles.

### `GET /api/prices/oracle/latest?kind=feed`
The newest update of every on-chain oracle (one row per chain and ticker), so an oracle that stopped
updating still appears. `kind` defaults to `feed`. `ageSec` runs from `observedAt` (else the block
time); `stale` is `ageSec > staleAfterSec` (`ORACLE_STALE_SEC`, default 3600 = the PriceOracle's
`maxPriceAge`).
```json
{ "kind": "feed", "staleAfterSec": 3600,
  "items": [{ "chainId": 11155111, "chainName": "Sepolia", "ticker": "NVDA", "priceE8": "18000000000",
    "time": "…", "observedAt": "…", "ageSec": 29100, "stale": true, "oracle": "0x…", "kind": "feed",
    "marketOpen": true, "txHash": "0x…" }] }
```

### `GET /api/swaps?ticker=&chainId=&trader=&before=&limit=50`
Every swap on our pools, newest first. `trader`: `bot`, `noise`, or `other` (did not go through
our router). `side` is the trader's: `BUY` = stock out of the pool.
```json
{
  "items": [{
    "chainId": 84532, "chainName": "Base Sepolia", "txHash": "0x…", "logIndex": 12, "blockNumber": 67360001,
    "time": "…", "ticker": "NVDA", "poolId": "0x…", "side": "BUY", "trader": "0xd94C…", "traderLabel": "bot",
    "quoteAmount": "4219030000", "stockAmount": "23646700000000000000", "priceE8": "18100000000", "tick": -224380,
    "explorerUrl": "https://sepolia.basescan.org/tx/0x…"
  }],
  "nextBefore": "…"
}
```

### `GET /api/indexer`
Indexer progress per chain. `alive` is false when a chain has not advanced for `INDEXER_STALE_SEC`
(default 120 s).
```json
{ "ok": true, "staleAfterSec": 120,
  "chains": [{ "chainId": 1301, "name": "Unichain Sepolia", "indexedBlock": 69541801, "safeHeadBlock": 69541801,
               "lagBlocks": 0, "updatedAt": "…", "alive": true, "streams": [] }] }
```

### `GET /api/control` (and `POST`, server-only)
The settings that can be changed while the bot runs (minimum net profit, paused / focused chains), what the bot
applied in its latest cycle, the limits and the change log. `GET` is public and read-only. `POST` changes a setting,
works from the server only and needs a token. Full reference: [CONTROL_API.md](CONTROL_API.md); what a chat AI must do
with it: [AI_SPEC.md](AI_SPEC.md).
```json
{ "writable": false, "limits": { "maxMinNetProfit": 50, "minActiveChains": 2, "defaultPauseTtlSec": 86400, "maxTtlSec": 604800 },
  "settings": { "minNetProfit": { "global": null, "perStock": {} }, "pausedChains": [], "focus": null },
  "applied": { "at": "…", "effective": { "activeChainIds": [84532, 1301, 11155111], "skippedChains": [], "minNetProfit": { "NVDA": "1" }, "ignored": [] },
               "scope": { "chainIds": [84532, 1301, 11155111], "tickers": ["NVDA"] }, "defaultMinNetProfit": "1", "chains": [{ "chainId": 84532, "name": "Base Sepolia" }] },
  "log": [] }
```

### `GET /api/events` (live stream)
Server-sent events: one `cycle` event per finished bot cycle (same fields as `/api/cycles` items).
Reconnects automatically and resumes where it left off.
```ts
const es = new EventSource("/api/events");
es.addEventListener("cycle", (e) => {
  const cycle = JSON.parse(e.data);
  // refresh /api/markets, /api/metrics, /api/trades (if cycle.outcome === "EXECUTED") ...
});
```
