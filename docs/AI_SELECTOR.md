# AI trade selector (`ai-selector-v1`)

A model chooses **one** of the trades the bot has computed, or WAIT. Today the bot trades with the deterministic
baseline ([`baseline-v1`](../bot/src/strategy/baseline.ts)); this strategy puts a model in that slot, behind the same risk
engine and executor, so the two can be compared.

Code: [`bot/src/strategy/ai.ts`](../bot/src/strategy/ai.ts) (candidates, prompt, validation),
[`bot/src/ai/model.ts`](../bot/src/ai/model.ts) (OpenRouter client), wiring in
[`bot/src/cli/run.ts`](../bot/src/cli/run.ts). Tests: [`bot/test/aiStrategy.test.ts`](../bot/test/aiStrategy.test.ts).

## What the model decides, and what it cannot

| The model decides | Code decides (the model never sees or writes it) |
|---|---|
| Which route: buy on venue A, sell on venue B | Addresses, raw amounts, calldata |
| Which size, out of the sizes offered | Quotes (live `V4Quoter` / SaucerSwap simulation), min-out, deadlines |
| WAIT instead of trading | The 8 risk checks, hook limits, circuit breaker, inventory rules |

A trade the model picks is still re-quoted and checked by the risk engine and may be rejected
(`VENUE_PAUSED`, `NET_PROFIT_BELOW_MINIMUM`, ...). Nothing in this strategy loosens a limit.

## How one decision works

1. **Candidates.** For each stock, every ordered pair of active venues where the sell venue is richer (Hedera included
   when `contracts/deployments/296.json` exists) gets the gross-maximising size and half and a quarter of it, capped
   at `AI_MAX_QUOTE_IN`. The best `AI_MAX_CANDIDATES` by local gross are quoted live; only those with a positive quoted gross are kept.
2. **No candidates, no model call.** Most cycles have none (the baseline logs `NO_GROSS_EDGE` in about 40% of cycles),
   so the model is called only when there is something to choose.
3. **One model call.** The input is JSON: candidate ids, route names, size and expected gross in USD, each venue's price and
   the bot's inventory in USD, the minimum net profit, the last five cycles. Temperature 0. The answer must be one of
   ```json
   {"action":"SELECT","candidateId":"c2","reasonCode":"NET_AFTER_COSTS|INVENTORY_READINESS|BALANCED","rationale":"..."}
   {"action":"WAIT","candidateId":null,"reasonCode":"PRESERVE_INVENTORY|UNCERTAIN|NO_SUITABLE_CANDIDATE","rationale":"..."}
   ```
   Extra fields, unknown codes, a candidate id that was not offered, or text that is not JSON are rejected.
4. **A bad answer is no trade.** A provider error, timeout, invalid answer or exhausted hourly budget produces
   `NO_ACTION` with `AI_ERROR`, `AI_INVALID_CHOICE` or `AI_BUDGET`. It is never turned into a guess.
5. **Risk engine and executor** run exactly as for the baseline.

## Modes

`STRATEGY` in the bot's environment (`ops.env` on the server):

| Value | Behaviour |
|---|---|
| `baseline` (default) | No model call. Nothing changes. |
| `ai-shadow` | The baseline trades. The model's pick is recorded next to it (`ai-shadow:*` entries in `proposal.contextUsed`, with whether it agrees with the baseline). A model failure never affects the trade. |
| `ai` | The model's pick is the proposal; cycles are recorded with `strategy.id = ai-selector-v1`. |

Run `ai-shadow` first, compare, then `ai` with a small cap.

| Setting | Default | |
|---|---|---|
| `OPENROUTER_API_KEY` | none | Required for `ai-shadow` and `ai` (the bot refuses to start without it). Already a server secret for the dashboard assistant. |
| `OPENROUTER_MODEL` | `deepseek/deepseek-v4.1-flash-1017` | Same default as the assistant. |
| `AI_MAX_QUOTE_IN` | `500` | Largest AI trade, whole USD. Larger candidates are not offered. |
| `AI_MAX_CANDIDATES` | `6` | Candidates quoted and shown per stock and cycle. |
| `AI_MAX_CALLS_PER_HOUR` | `1000` | Cost cap, per bot process, shared by all stocks (one cycle every 15 s with four stocks is up to 960 calls an hour). |
| `AI_FOCUS_CHAIN_ID` | none | Only offer routes that buy or sell on this chain, e.g. `296` so every AI decision has a Hedera leg. Unset: every route. |
| `AI_TIMEOUT_MS` | `20000` | A slower answer counts as `AI_ERROR`. |

## What is recorded (the decision trail)

For every decision, `GET /api/cycles/:id` shows the proposal's `rationale` (the model's reason code and sentence) and
`contextUsed`:

```
model:<model that answered>      candidates:<12-hex digest of the offered set>
choice:c2 of 5                   baseline-route:same|different
latencyMs:3120                   tokens:812+37
```

The digest ties a decision to the candidate set the model saw. The execution legs, risk checks and transaction hashes
are the same as for any cycle, so a Hedera leg can be checked on HashScan.

## Getting a Hedera leg

Hedera has only the NVDA pool, and only a small share of trades touch it. To make the model choose among routes that
include Hedera, restrict the bot to NVDA (`STOCKS=NVDA`) and focus the control API on Hedera plus one EVM chain
([CONTROL_API.md](CONTROL_API.md)). The model may still pick another route or WAIT; a trade is never forced.

## What this is not

- Not autonomous trading: the model chooses among candidates the code computed, and the risk engine can overrule it.
- Not a profit claim. Whether it beats the baseline is what `ai-shadow` measures.
- Not a cryptographic proof that a model made a decision. The record is a log kept by the bot.
- The model sees the data above and nothing else. Treat anything it returns as untrusted text.
