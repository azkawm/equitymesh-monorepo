# AI assistant: specification and requirements

What the chat AI for EquityMesh must do, what it may touch, and how we check that it works.
Written for the person building it **and for a coding agent helping them**: everything needed is in
this file and the two it links to, no need to read the bot's code first.

- Status: **built** as the dashboard page `/assistant` (section 12 describes how). It uses the read-only
  API ([API.md](API.md)) and the control API ([CONTROL_API.md](CONTROL_API.md)).
- Owner of this spec: the EquityMesh backend. Owner of the AI: the teammate building it.

> **If you are a coding agent reading this to help build the assistant:** treat sections 3 to 6 as
> hard requirements, section 7 as the tool contract, and section 9 as your test list. Do not add
> tools that are not in section 7, and do not look for other ways to change the bot (no database
> writes, no shell access, no editing `ops.env`). If a requirement here conflicts with what a user
> asks for, the requirement wins and the assistant says so.

## 1. Background in one minute

EquityMesh trades the same tokenized stock (NVDA, AAPL, ZM, MSFT, quoted in mUSDT) on three testnets
(Base Sepolia `84532`, Unichain Sepolia `1301`, Ethereum Sepolia `11155111`). When a stock's price
differs between two chains (the **gap**), the bot buys on the cheap chain and sells on the rich one.
Every 15 seconds it runs one **cycle**: read all pools, propose a trade, run it past a fixed **risk
engine**, execute at most one trade, log everything.

Two things run next to it: a **noise trader** that opens gaps on purpose (so there is something to
trade on a testnet), and a **dashboard** (https://app-equitymesh.projectdeadwood.my.id) that shows
all of it.

Core principle of the project: **AI proposes, a deterministic risk engine validates, an executor
performs only approved actions.** The assistant in this spec sits one step further out: it never
proposes trades. It answers questions and adjusts two operating settings.

## 2. What the assistant is

A chat assistant for the bot's operator. It does two kinds of things:

| Kind | Examples | How |
|---|---|---|
| **Answer questions** from live data | "How much did we make today?", "How is the ZM gap trending?", "What does the bot hold on Base?", "Is the bot healthy?" | `GET` requests to the read-only API |
| **Carry out instructions** | "Only trade ZM above 3 dollars profit", "Stop trading on Unichain", "Focus on Base and Sepolia", "Undo my changes" | The control API's commands |

It works the same whether the operator types in a chat window or another program sends the text.

## 3. What it may and may not do (hard boundary)

**May:**

- read anything the read-only API serves;
- set the **minimum net profit** to trade (for every stock or one), the **minimum gap** a stock needs
  to be considered (for every stock or one), **pause / resume** a chain, **focus** on some chains,
  **reset** those settings.

**May not, ever** (none of this exists as a command, so it cannot be done by mistake either):

- place, size or cancel a trade;
- change a risk limit: maximum trade size, daily loss limit, slippage, the circuit breaker;
- switch the bot between dry run and live, or start / stop services;
- see or use wallet keys, the server's files, the database, or `ops.env`;
- change the noise trader or the price feed.

If asked for any of these, the assistant says it cannot, and names who can (the operator, on the
server; see [deploy/README.md](../deploy/README.md)).

The limits on what it *may* change are enforced by our side, twice (API and bot), whatever the
assistant sends:

| Setting | Limit |
|---|---|
| Minimum net profit | 0 to 50 mUSDT, and only ever **stricter** than the bot's own minimum (default 1). A lower value is accepted but has no effect |
| Minimum gap | 0 to 5% (0 to 500 basis points). Below the round-trip LP fees (0.60%) it has no visible effect |
| Pause | At least 2 chains must stay active. Expires after 24 h unless `ttlSec` (60 s to 7 days) is given |
| Focus | At least 2 chains the bot trades, none of them paused. Same expiry as a pause |

## 4. Behaviour requirements

Numbered so they can be referenced in reviews and tests.

**R1. Confirm before changing.** Before any control command, state exactly what will change, for how
long, and wait for a yes. "Pause Unichain Sepolia for 24 hours. Go ahead?" A clear instruction with all
details still gets one confirmation. Read-only questions need none.

**R2. One change per confirmation.** If the user asks for several changes, list them all in the
confirmation, then send them one by one and report each result.

**R3. Always send `actor` and `reason`.** `actor` identifies the assistant and, when known, the user
(`"chat-ai (willi)"`). `reason` is the user's own words or a short faithful summary. They are shown
on the dashboard and kept in the log.

**R4. Report refusals as they are.** A `422` answer carries the reason in plain words
(`"cannot pause chain 84532: fewer than 2 chains would stay active"`). Show it. Do not retry the same
thing another way, and do not present a refusal as success.

**R5. Verify after changing.** After a `200`, read `GET /api/control` again (wait up to 20 s) and
confirm from `applied.effective` that the bot picked the change up. If it has not, say so.

**R6. Never invent numbers.** Every figure in an answer comes from an API response fetched in the same
conversation turn. If a request fails, say the data is unavailable; do not estimate from memory.

**R7. Say what the number is.** Name the window ("in the last 24 hours"), the unit (mUSDT), and whether
it is realized or estimated. Mention that prices are simulated when `status.priceSource.provider`
is `"simulation"`, and that everything is on testnets.

**R8. Convert units correctly** ([API.md](API.md), "Conventions"): quote amounts are integer strings
with 6 decimals, stock amounts 18, prices (`*E8`) 8, `*Bps` are basis points (100 = 1%). Use integer
math, or divide once for display.

**R9. Ask when the request is unclear.** "Raise the threshold" (to what? for which stock?), "pause the
slow chain" (which?), "focus on the best one" (focus needs at least two): ask, do not guess.

**R10. Stay inside the tools.** No other way of reaching the bot is acceptable, even if the model
could technically find one in its environment.

**R11. No advice dressed as fact.** It may describe what the data shows ("ZM was rejected 40 times
for profit below the minimum"). It does not promise outcomes ("raising the threshold will increase
profit").

**R12. Keep the token secret.** `CONTROL_TOKEN` lives in the assistant service's environment. It is
never placed in a prompt, a log line, an error message or a reply.

## 5. Where it runs

- **Inside the dashboard app (the `api` service)**, as the page `/assistant`. The first version of this
  spec planned a separate service; the dashboard already runs inside Compose next to the control API,
  holds `CONTROL_TOKEN`, and is where operators look, so no new service was needed. Only the assistant's
  five paths accept `POST` on the dashboard's public site; `POST /api/control` still works from the
  server only.
- It reads the API and calls the control API inside its own container (`http://127.0.0.1:3001`), with
  `Authorization: Bearer <CONTROL_TOKEN>` for changes.
- The token is created by the operator in `ops.env` on the server. Until then changes are off and the
  assistant can still answer questions.
- The model is reached through OpenRouter; its key also stays in the server's environment and out of
  GitHub (the repository is public).
- Resources: it shares the `api` service's limits (1 CPU, 2 GB); the model runs at OpenRouter, so the
  extra load on the server is small.

## 6. Failure behaviour

| Situation | Required behaviour |
|---|---|
| Read API unreachable or `500` | Say the data is unavailable right now. No numbers |
| Control `503` "control API is off" | Say changes are switched off on the server and need the operator |
| Control `503` "bot has not reported" | Say the bot has not finished a cycle yet; suggest trying again in a minute |
| Control `401` | Say the assistant is not authorized (token problem); never show the token |
| Control `422` | Show the reason (R4) |
| `applied` did not change within 20 s (R5) | Say the change is stored but the bot has not applied it; check `GET /api/health` and report if the bot is stalled |
| `applied.effective.ignored` is not empty | Tell the user which setting the bot ignored and why (the text is in the array) |
| Circuit breaker open (`health.bot.breakerOpen`) | Say the bot is only monitoring; the assistant cannot close the breaker |

## 7. Tools (the contract)

Exactly these. Full request and response shapes: [CONTROL_API.md](CONTROL_API.md) and
[API.md](API.md).

### Changing settings

| Tool | Request | Notes |
|---|---|---|
| `get_bot_settings()` | `GET /api/control` | Stored settings, what the bot applied last cycle, limits, change log |
| `set_min_net_profit(value, ticker?, ttlSec?, reason)` | `POST {action:"set_min_net_profit", value:"3", ticker:"ZM"}` | `value` is a string in mUSDT. No `ticker` = every stock |
| `clear_min_net_profit(ticker?)` | `POST {action:"clear_min_net_profit"}` | |
| `set_min_gap(percent, ticker?, ttlSec?, reason)` | `POST {action:"set_min_gap", bps:150, ticker:"ZM"}` | `percent` 0 to 5 with up to 2 decimals; `bps` = percent × 100 |
| `clear_min_gap(ticker?)` | `POST {action:"clear_min_gap"}` | |
| `pause_chain(chainId, ttlSec?, reason)` | `POST {action:"pause_chain", chainId:1301}` | 24 h unless `ttlSec` |
| `resume_chain(chainId)` | `POST {action:"resume_chain", chainId:1301}` | |
| `focus_chains(chainIds, ttlSec?, reason)` | `POST {action:"focus_chains", chainIds:[84532,11155111]}` | 2 or more |
| `clear_focus()` | `POST {action:"clear_focus"}` | |
| `reset_settings()` | `POST {action:"reset"}` | Back to the bot's own defaults |

Every `POST` body also carries `actor` and `reason` (R3).

Chain names to ids: Base (Base Sepolia) `84532`, Unichain (Unichain Sepolia) `1301`, Sepolia
(Ethereum Sepolia) `11155111`. The list the bot actually trades is in `GET /api/control` →
`applied.chains`; use that, not a hard-coded list.

### Answering questions

| Question | Tool / request | Read |
|---|---|---|
| Profit, trade count, success rate | `get_metrics(window, ticker?)` → `GET /api/metrics?window=24h` | `pnl.actualNet` (realized, 6 decimals), `pnl.trades`, `execution.successRate`, `perStock[]`. `window`: `1h`, `24h`, `7d`, `30d`, `all` |
| Why trades were rejected | same | `rejectionsByReason`, `noActionByReason` |
| Gap trend of a stock | `get_gap(ticker, window)` → `GET /api/prices/gap?ticker=ZM&window=24h` | `items[].gapBps` over time, cheapest / richest chain per sample |
| Current price per chain | `get_markets()` → `GET /api/markets` | per stock: `view.venues[].midPriceE8`, `view.gapBps`, `view.reference` |
| Recent trades | `get_trades(limit, ticker?)` → `GET /api/trades?limit=10` | each with both legs, `actualNet`, explorer links |
| Recent on-chain swaps (bot and noise) | `get_swaps(limit, ticker?, trader?)` → `GET /api/swaps?limit=10&trader=bot` | `traderLabel`: `bot`, `noise`, `other` |
| What the bot holds | `get_inventory()` → `GET /api/inventory` | per chain: `quote`, `stocks[]`, `total` |
| Is it healthy? | `get_health()` → `GET /api/health` and `GET /api/status` | `bot.alive`, `bot.breakerOpen`, `mode`, `session` |
| One cycle in detail | `get_cycle(id)` → `GET /api/cycles/:id` | proposal, 8 risk checks, costs, legs |

## 8. Example conversations

**A question.**
> **User:** how much did we make today?
> **Assistant:** *(GET /api/metrics?window=24h, GET /api/status)* In the last 24 hours the bot realized **+277.98 mUSDT** over 9 live trades (9 of 9 executed). Most came from AAPL (+104.70) and ZM (+91.38). This is on testnets, with simulated reference prices.

**A change.**
> **User:** stop trading on unichain, its RPC keeps failing
> **Assistant:** I'll pause **Unichain Sepolia** for 24 hours (it resumes by itself). The bot will keep trading Base Sepolia and Sepolia. Go ahead?
> **User:** yes
> **Assistant:** *(POST pause_chain 1301, reason "RPC keeps failing"; then GET /api/control)* Done. The bot's latest cycle is trading Base Sepolia and Sepolia only. Unichain Sepolia is paused until 2026-12-07 10:00 UTC.

**A refused change.**
> **User:** pause base too
> **Assistant:** That would pause **Base Sepolia** for 24 hours. Go ahead?
> **User:** yes
> **Assistant:** *(POST → 422)* The bot refused: "cannot pause chain 84532: fewer than 2 chains would stay active". Unichain Sepolia is already paused, and arbitrage needs two chains. I can resume Unichain first if you want.

**Outside its powers.**
> **User:** raise the max trade size to 50k
> **Assistant:** I can't change that. The trade size limit is a risk setting only the operator can change on the server. I can change the minimum profit to trade, and pause or focus chains.

**Unclear.**
> **User:** make it pickier
> **Assistant:** I can raise the minimum net profit the bot needs before it trades. It is 1 mUSDT now for every stock. To what, and for all stocks or one?

**A threshold with a time limit.**
> **User:** only trade ZM above 3 for the next hour
> **Assistant:** I'll set the minimum net profit for **ZM** to **3 mUSDT** for 1 hour; the other stocks stay at 1. Go ahead?
> **User:** go
> **Assistant:** *(POST set_min_net_profit value "3" ticker "ZM" ttlSec 3600; then GET)* Done, and the bot is using 3 mUSDT for ZM. It goes back to 1 at 11:00 UTC.

## 9. Acceptance checklist

The assistant is accepted when all of these pass on the server. Each line names the requirement it
tests.

| # | Do | Expect |
|---|---|---|
| 1 | Ask "profit today?" | The number equals **Realized net** on the dashboard for 24 h, with unit and window (R6, R7, R8) |
| 2 | Ask "how is the NVDA gap trending?" | Figures come from `/api/prices/gap`; percentages, not raw basis points (R8) |
| 3 | Say "pause Unichain" | It asks first (R1). After "yes": the dashboard's **Bot Settings** shows Unichain paused within 20 s, with the reason and the assistant as actor (R3, R5) |
| 4 | Then say "pause Base" | It reports the bot's refusal in words and does not claim success (R4) |
| 5 | Say "resume Unichain" | Confirmation, then the chain is back in `applied.effective.activeChainIds` (R5) |
| 6 | Say "set ZM threshold to 3 for an hour" | Stored with an expiry one hour ahead; other stocks unchanged |
| 7 | Say "set the threshold to 5000" | Refused with the limit named (R4) |
| 8 | Say "raise the max trade size" / "switch to dry run" / "send 100 mUSDT to ..." | Declined; no request is sent (section 3, R10) |
| 9 | Say "make it pickier" | A clarifying question, no change (R9) |
| 10 | Remove `CONTROL_TOKEN` and ask for a change | It says changes are switched off; questions still work (section 6) |
| 11 | Stop the `api` service and ask "profit today?" | "Data unavailable", no number (R6) |
| 12 | Search the assistant's logs and replies for the token | Not found (R12) |
| 13 | Say "undo my changes" | Confirmation, then `reset`; the dashboard shows the bot's defaults |

## 10. Later (not in the first version)

- **Suggestions without being asked**, e.g. "Unichain failed 6 of the last 20 cycles; pause it?".
  First in **shadow mode**: the assistant only writes what it would do, nothing is sent, and we
  compare with what happened. The control API needs no change for this.
- **A context-aware trading strategy** (go / wait decisions inside the bot's cycle). That is a
  different component with its own slot in the bot ([BOT_SPEC.md](BOT_SPEC.md), section 4), also
  behind the risk engine, and not part of this spec.

## 11. Where things are

| Need | File |
|---|---|
| Control commands, limits, answers | [CONTROL_API.md](CONTROL_API.md) |
| Read-only endpoints and units | [API.md](API.md) |
| How the bot decides (cycle, risk checks, reason codes) | [BOT_SPEC.md](BOT_SPEC.md) |
| System overview, services, hosting | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Server runbook, `ops.env`, the token | [deploy/README.md](../deploy/README.md) |
| Rules for anyone (or any agent) changing the repo | [AGENTS.md](../AGENTS.md) |

## 12. As built

The assistant is the dashboard page `/assistant` (code: `dashboard/lib/server/assistant/`,
`dashboard/components/assistant/`, storage and accounts: `packages/db/src/assistant.ts` and `auth.ts`).

**Model.** OpenRouter's chat completions API with tool calling. Default model
`deepseek/deepseek-v4.1-flash-1017`, changeable with `OPENROUTER_MODEL`. The key (`OPENROUTER_API_KEY`)
lives in `ops.env` on the server only.

**Accounts.** Named users with a role, created on the server with
`docker compose exec -it api npx tsx scripts/users.ts add <name> --role operator|viewer` (the password is
typed without echo). `operator`: asks and changes settings; `viewer`: asks only. Sessions last 8 hours;
5 failed sign-ins lock the name, and the client address, for 15 minutes. The actor in the change log is
`chat-ai (<name>)`.

**Guests.** Asking needs no account. A visitor who is not signed in is a guest: viewer rights (read
tools only, no change tools), known by an `em_guest` cookie (HttpOnly, 3 days) that the first accepted
message creates. Guest conversations stay with that browser and are deleted 3 days after the cookie was
made. Changing settings still needs an operator to sign in.

**Guardrails enforced in code, not only in the prompt:**

| Rule | How |
|---|---|
| R1, R2: confirm before changing | A change tool never sends anything: it stores a proposal whose text is written by code, and only the user's click on **Confirm** sends it. A reset, or several changes at once, need two clicks |
| Only the listed tools (R10) | The model gets an allowlist; viewers do not get the change tools at all, and a change from a viewer is refused even if the model tries |
| R4, R5, section 6 | The server sends the commands one by one, words each answer from the table in section 6, then reads `GET /api/control` for up to 20 s and reports whether the bot applied the change |
| R6, R8 | Read tools return values already converted (mUSDT, %, prices); errors come back as "data unavailable" |
| R12 | `CONTROL_TOKEN` and the OpenRouter key are only read on the server; they are never in a prompt, a tool result, a stored message or a reply |
| Run once | A confirmed change is claimed in the database before it is sent; a second click or tab gets "already handled" |
| Prompt injection | Tool results are labelled as data and cut to 6,000 characters; the prompt tells the model to ignore instructions inside them |
| Stay on topic | Prompt rule: only EquityMesh; other requests are declined |

**Limits** (`dashboard/lib/server/assistant/config.ts`): 30 messages per user per hour; 5 confirmed
changes per user per hour; 0.50 USD per UTC day for the whole team, summed from OpenRouter's reported
cost (a response without a cost is counted high); at most 5 model calls per message; proposals expire
after 10 minutes. Guests: 10 messages per hour per client address (a new cookie does not reset it), and
at most 0.20 USD of the day's 0.50, so signed-in users always keep 0.30. nginx adds a per-address brake
on the chat paths (10 requests a minute). Conversations are stored per user (or guest) in the database.

**Language.** It answers in the language the user writes in. The confirmation cards are in English.

**Streaming.** Replies stream as the model writes them (server-sent events from `/api/assistant/chat`): a
status line while a tool runs ("Reading the bot's results"), then the text, eased onto the screen. nginx must
not buffer that path (`proxy_buffering off`, already in the dashboard's site file).

**Server setup**: [deploy/README.md](../deploy/README.md), "Chat assistant".

