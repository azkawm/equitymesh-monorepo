# Control API

The few things that can be changed while the bot runs, by an operator, a script or a chat AI. All
three use the same commands, so the bot behaves the same whoever asks. What a chat AI must do with
them (confirm, give reasons, verify, never invent numbers): [AI_SPEC.md](AI_SPEC.md).

```
chat AI  ─┐
terminal ─┼─→  POST /api/control  →  settings in the database  →  the bot applies them next cycle (≤ 15 s)
script   ─┘        limits + change log
```

What can be changed:

| Setting | Effect | Limits |
|---|---|---|
| **Minimum net profit** to trade, for every stock or one | The bot rejects trades below it (`NET_PROFIT_BELOW_MINIMUM`) | 0 to 50 mUSDT. Only ever **stricter** than the bot's own minimum (`MIN_NET_PROFIT`, default 1): a lower value has no effect. No expiry unless `ttlSec` is given |
| **Minimum gap** to consider a stock, for every stock or one | A stock whose cross-chain gap is below it is skipped that cycle (`NO_ACTION`, `BELOW_MIN_GAP`): no strategy, no quotes | 0 to 500 basis points (5%), whole numbers. Anything below the round-trip LP fees (0.60%) has no visible effect, because the bot already needs the gap to cover them. No expiry unless `ttlSec` is given |
| **Pause a chain** | The bot neither reads nor trades that chain | At least 2 chains must stay active. Ends by itself after 24 h (`ttlSec`: 60 s to 7 days) |
| **Focus** on some chains | Only these chains are read and traded | At least 2 chains the bot trades, not paused. Same expiry as a pause |

What can **not** be changed from here, by design: maximum trade size, daily loss limit, slippage, the
circuit breaker, DRY_RUN / LIVE, wallets and keys. The bot checks the limits again itself, so a bug
in this API cannot push it outside them. Without valid settings the bot runs on its own defaults.

## Where it runs

- Inside the `api` service (the dashboard app): `http://api:3001/app/api/control` from another container
  of the compose project, `http://127.0.0.1:3001/app/api/control` on the server itself (the dashboard runs under `/app`).
- **`GET` is public** (read-only, also through the public API domain).
- **`POST` works from the server only**: the public nginx sites pass `GET` alone. It also needs a
  token: `Authorization: Bearer <CONTROL_TOKEN>`.
- `CONTROL_TOKEN` (24+ random characters) lives in `ops.env` on the server (see
  [deploy/README.md](../deploy/README.md)). **Without it `POST` is off** (`503`); that is the default.

## Read: `GET /api/control`

```jsonc
{
  "writable": true,                       // false = no CONTROL_TOKEN configured, changes are off
  "limits": { "maxMinNetProfit": 50, "maxMinGapBps": 500, "minActiveChains": 2, "defaultPauseTtlSec": 86400, "maxTtlSec": 604800 },
  "settings": {                           // what is stored and not expired
    "minNetProfit": {
      "global": null,
      "perStock": { "ZM": { "value": "3", "expiresAt": null, "updatedAt": "2026-12-06T10:00:00.000Z", "actor": "chat-ai", "reason": "gas is up" } }
    },
    "minGapBps": { "global": null, "perStock": { "ZM": { "value": "150", "expiresAt": null, "updatedAt": "…", "actor": "chat-ai (willi)", "reason": "only wide ZM gaps" } } },
    "pausedChains": [{ "chainId": 1301, "value": true, "expiresAt": "2026-12-07T10:00:00.000Z", "updatedAt": "…", "actor": "chat-ai", "reason": "RPC failing" }],
    "focus": null
  },
  "applied": {                            // what the bot did with them in its latest cycle (null before its first)
    "at": "2026-12-06T10:00:15.000Z",
    "effective": {
      "activeChainIds": [84532, 11155111],
      "skippedChains": [{ "chainId": 1301, "why": "paused" }],
      "minNetProfit": { "NVDA": "1", "AAPL": "1", "ZM": "3", "MSFT": "1" },
      "minGapBps": { "NVDA": 0, "AAPL": 0, "ZM": 150, "MSFT": 0 },   // 0 = no minimum gap; absent from bots older than the setting
      "ignored": []                       // settings the bot could not apply, with the reason
    },
    "scope": { "chainIds": [84532, 1301, 11155111], "tickers": ["NVDA", "AAPL", "ZM", "MSFT"] },
    "defaultMinNetProfit": "1",
    "chains": [{ "chainId": 84532, "name": "Base Sepolia" }, { "chainId": 1301, "name": "Unichain Sepolia" }, { "chainId": 11155111, "name": "Sepolia" }]
  },
  "log": [ { "id": 7, "at": "…", "actor": "chat-ai", "action": "pause_chain", "key": "pause:1301", "oldValue": null, "newValue": "1", "expiresAt": "…", "reason": "RPC failing" } ]
}
```

## Change: `POST /api/control`

One JSON body per change. Every body needs `actor` (who is asking: `"chat-ai"`, a person's name) and
may carry `reason` (shown on the dashboard and kept in the log).

| `action` | Other fields | Example |
|---|---|---|
| `set_min_net_profit` | `value` (string, mUSDT), optional `ticker`, optional `ttlSec` | `{"actor":"chat-ai","action":"set_min_net_profit","value":"3","ticker":"ZM","reason":"gas is up"}` |
| `clear_min_net_profit` | optional `ticker` | `{"actor":"chat-ai","action":"clear_min_net_profit","ticker":"ZM"}` |
| `set_min_gap` | `bps` (number, whole basis points, 0 to 500), optional `ticker`, optional `ttlSec` | `{"actor":"chat-ai","action":"set_min_gap","bps":150,"ticker":"ZM","reason":"only wide gaps"}` |
| `clear_min_gap` | optional `ticker` | `{"actor":"chat-ai","action":"clear_min_gap","ticker":"ZM"}` |
| `pause_chain` | `chainId`, optional `ttlSec` | `{"actor":"chat-ai","action":"pause_chain","chainId":1301,"reason":"RPC failing"}` |
| `resume_chain` | `chainId` | `{"actor":"chat-ai","action":"resume_chain","chainId":1301}` |
| `focus_chains` | `chainIds` (2 or more), optional `ttlSec` | `{"actor":"chat-ai","action":"focus_chains","chainIds":[84532,11155111]}` |
| `clear_focus` | | `{"actor":"chat-ai","action":"clear_focus"}` |
| `reset` | | `{"actor":"chat-ai","action":"reset"}` (back to the bot's defaults) |

Chain ids: Base Sepolia `84532`, Unichain Sepolia `1301`, Sepolia `11155111`.

```bash
curl -s http://127.0.0.1:3001/app/api/control \
  -H "authorization: Bearer $CONTROL_TOKEN" -H 'content-type: application/json' \
  -d '{"actor":"chat-ai","action":"pause_chain","chainId":1301,"reason":"RPC failing"}'
```

Answers:

| Status | Meaning |
|---|---|
| `200` | Applied. The body is `{ "ok": true, "note": "...", ...the same fields as GET }` |
| `400` | Malformed: not JSON, missing `actor`, unknown `action`, wrong field type |
| `401` | Missing or wrong token |
| `422` | Understood but **not allowed**; `error` says why, in words a chat can show: `"cannot pause chain 84532: fewer than 2 chains would stay active"`, `"value must be at most 50: above that the bot would never trade"`, `"bps must be at most 500 (5%)"`, `"unknown stock TSLA; the bot trades NVDA, AAPL, ZM, MSFT"` |
| `503` | Changes are off (no `CONTROL_TOKEN`), or the bot has not completed a cycle yet |

## Without AI: the terminal

Same API, same limits:

```bash
cd /opt/equitymesh/app
docker compose exec bot tsx src/cli/control.ts show
docker compose exec bot tsx src/cli/control.ts threshold 3            # every stock
docker compose exec bot tsx src/cli/control.ts threshold 2.5 ZM --ttl 3600
docker compose exec bot tsx src/cli/control.ts gap 1.5 ZM                # only consider ZM at a 1.5%+ gap
docker compose exec bot tsx src/cli/control.ts gap clear ZM
docker compose exec bot tsx src/cli/control.ts pause unichain --reason "RPC failing"
docker compose exec bot tsx src/cli/control.ts resume unichain
docker compose exec bot tsx src/cli/control.ts focus base sepolia
docker compose exec bot tsx src/cli/control.ts focus clear
docker compose exec bot tsx src/cli/control.ts reset
```

(Locally: `npm run control -- show`, with `CONTROL_TOKEN` and `CONTROL_API_URL` in the shell.)

## For a chat AI: tools

Give the model these tools; each maps to one request. Keep the token in the AI service's
environment, never in the prompt. The built assistant (dashboard `/assistant`, [AI_SPEC.md](AI_SPEC.md))
uses exactly these, and sends a change only after the user confirms it.

| Tool | Request | Use when the user says |
|---|---|---|
| `get_bot_settings` | `GET /api/control` | "what's the threshold?", "is any chain paused?" |
| `set_min_net_profit(value, ticker?, ttlSec?, reason)` | `POST` `set_min_net_profit` | "only trade ZM above 3 dollars profit" |
| `clear_min_net_profit(ticker?)` | `POST` `clear_min_net_profit` | "back to the normal threshold" |
| `set_min_gap(percent, ticker?, ttlSec?, reason)` | `POST` `set_min_gap` (`bps` = percent × 100) | "only look at ZM when the gap is above 1.5%" |
| `clear_min_gap(ticker?)` | `POST` `clear_min_gap` | "drop the gap rule" |
| `pause_chain(chainId, ttlSec?, reason)` | `POST` `pause_chain` | "stop trading on Unichain" |
| `resume_chain(chainId)` | `POST` `resume_chain` | "turn Unichain back on" |
| `focus_chains(chainIds, ttlSec?, reason)` | `POST` `focus_chains` | "focus on Base and Sepolia" |
| `clear_focus()` / `reset()` | `POST` | "watch every chain again", "undo my changes" |

Questions about results use the existing read-only API ([API.md](API.md)), no token needed:

| Question | Request |
|---|---|
| "How much did we make today?" | `GET /api/metrics?window=24h` → `pnl.actualNet` (raw mUSDT, 6 decimals), `pnl.trades`, `execution.successRate`, `perStock[]` |
| "How is the ZM gap trending?" | `GET /api/prices/gap?ticker=ZM&window=24h` |
| "What were the last trades?" | `GET /api/trades?limit=10` |
| "What does the bot hold?" | `GET /api/inventory` |
| "Is the bot healthy?" | `GET /api/health`, `GET /api/status` |

Advice for the prompt: always pass `reason` (the user's words), report the `error` of a `422` as it
is, and after a change read `applied` from the next `GET` to confirm the bot picked it up.

## How it is built

- Settings, the change log and "what the bot applied" are three tables in the shared database
  (`packages/db/src/control.ts`). They are created on first use and are not a numbered migration, so
  an older build still opens the database after a rollback and simply ignores them.
- The bot (`bot/src/cli/run.ts`, `bot/src/cycle.ts`) reads the settings at the start of every cycle,
  resolves them against the chains and stocks it trades (`resolveControl`), leaves the skipped chains
  out of the cycle and raises the minimum net profit per stock. A read error means "no settings".
- The dashboard shows them in **Bot Settings** on the Overview (read-only).
