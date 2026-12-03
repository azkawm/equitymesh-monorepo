# Price API contract (US stocks)

The bot reads one reference price per stock from an HTTP API. The response format is the same as the
TorontoX oracle API. The bot only needs the fields marked **required**.

## Request

```
GET <PRICE_API_BASE_URL>/<TICKER>        e.g. GET https://<host>/api/v1/oracle/NVDA
```

- Tickers: `NVDA`, `AAPL`, `ZM`, `MSFT` (upper case, the same ticker as in the deployment files).
- The bot sets `PRICE_API_BASE_URL` in `bot/.env` (a trailing slash is fine) and `PRICE_API_QUOTE=USD`.

## Response (HTTP 200, JSON)

```json
{
  "baseAsset": "NVDA",
  "quoteAsset": "USD",
  "spotPrice": "178.30",
  "oraclePrice": "178.2000000000",
  "oracleType": "SMA",
  "oraclePeriod": "5m",
  "oracleWindow": 200,
  "oracleCalculationTime": 1796242800000,
  "nextUpdate": 1796242860000,
  "time": 1796242830123
}
```

| Field | Required | Meaning |
|---|---|---|
| `baseAsset` | yes | The ticker. Must equal the requested ticker. |
| `quoteAsset` | yes | Must be `USD`. |
| `oraclePrice` | yes | Price as a **decimal string** (not a number), > 0. Up to 8 decimals are used. |
| `oracleCalculationTime` | yes | When `oraclePrice` was computed, **Unix milliseconds**. |
| others | no | Shown in logs only. |

## Errors

- Unknown ticker: HTTP 404, e.g. `{"error":"unknown_asset"}`.
- Any non-200 status, non-JSON body, wrong ticker/currency, or a missing/invalid field makes the bot
  skip **that stock** for the cycle (`PRICE_SOURCE_ERROR`); other stocks keep trading.
- A price older than `MAX_API_PRICE_AGE_SEC` (default 600 s) fails the freshness check.

## Testing without the real API

`npm run bot:price-stub` serves this format on `http://127.0.0.1:8787/api/v1/oracle/<TICKER>` from
`bot/price-stub.json` (falls back to `price-stub.example.json`), re-read on every request.
