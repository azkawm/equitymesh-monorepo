# dashboard/

Operator web app for EquityMesh. **UI scaffold on mock data**: not connected to the bot yet. Next.js 16 (App Router), TypeScript, Tailwind CSS 4, same visual system as `landing/`.

```shell
npm install                 # from the repo root (npm workspaces)
npm run dashboard:dev       # http://localhost:3001
npm run test -w dashboard   # formatting, fixtures, derived metrics
npm run lint -w dashboard
npm run typecheck -w dashboard
```

## Screens

| Route | Answers |
|---|---|
| `/` Overview | Does anything need me now (open breaker, one-sided position)? Then the `docs/BOT_SPEC.md` §2.4 metrics and the latest cycles. |
| `/cycles` | Every cycle, filterable by outcome, stock and mode (GET form, so filtered views have URLs). |
| `/cycles/[cycleId]` | One cycle in decision order: market, proposal, risk checks, costs (estimated vs actual), legs, inventory, timings. |
| `/markets` | Gap over time per stock (small multiples, 0.60% round-trip LP fee line, markers for executed / dry-run / rejected / partial cycles), then a stock × chain price grid and each chain's contracts. |
| `/issuer` | Registered assets per chain, the bot's default policy (read-only), and a registration form that is visibly disabled. |

## Data: what is real and what is mock

| Data | Source |
|---|---|
| Chains, tickers, pool IDs, contract addresses, quote token | **Real**: `contracts/deployments/*.json`, read at build time (`lib/deployments.ts`) |
| Default risk policy | **Real**: copied from `bot/src/config/env.ts` (`lib/policy.ts`) |
| Cycle records (prices, balances, outcomes, times) | **Mock**: `lib/mock/fixtures.ts`, hand-built in the bot's log shape. Legs carry no transaction hash. |

Every screen shows a "Mock data" badge, and the footer says the same.

## Integrating the real log

1. `lib/data/index.ts` is the only module screens read from. Replace the fixture reads with a server-side reader of `bot/logs/cycles.jsonl` (one JSON object per line), keeping the same function signatures.
2. `lib/types/cycle-record.ts` mirrors **schemaVersion 3** from `bot/src/log/cycleRecord.ts`. `docs/BOT_SPEC.md` §2 still describes v2 (mIDR); the code is the source of truth.
3. Switch `DATA_SOURCE` to a real label, and replace `lib/policy.ts` with the running bot's effective policy.

## Charts

Hand-built SVG, no chart library (`components/charts/`).

- **Gap over time** answers "did the bot act when the gap was wide?". It plots `markets[].gapBps` from every cycle. The line is neutral gray, and event markers use status colors plus a distinct shape each, so color is never the only cue. Colors were checked with the dataviz palette validator against the panel surface. Hover or the arrow keys read any cycle; markers link to their cycle; "Show as a Table" lists the summary and every event.
- **Price ladder** (cycle detail) puts the venue prices and the reference on one axis, with the traded pair in blue. Every value is printed, and the venue table underneath is its table view.

## Notes

- Tokens and primitives (`MeshMark`, `StatusIndicator`, `Metric`, `TechnicalLabel`) are copied from `landing/`. Extract a shared package once both apps settle.
- `ts-api-utils` is pinned to exactly `2.4.0` for the same reason as in `landing/`: typescript-eslint does not support the TypeScript 7 hoisted from `bot/` yet.
- No wallet or sign-in. Read-only by design: the UI never changes bot policy.
