# dashboard/

Operator web app for EquityMesh **and** the read-only JSON API it reads (`app/api/*`, see [docs/API.md](../docs/API.md)). Next.js 16 (App Router), TypeScript, Tailwind CSS 4, same visual system as `landing/`.

```shell
npm install                 # from the repo root (npm workspaces)
npm run dashboard:dev       # http://localhost:3001/app
npm run test -w dashboard   # API routes against a seeded database, UI helpers
npm run lint -w dashboard
npm run typecheck -w dashboard
```

### Developing without a local database

The UI reads everything over HTTP from the API. With no `data/equitymesh.db` on your machine, point it at a running deployment in `dashboard/.env.local`:

```shell
EQUITYMESH_API_URL=https://api-equitymesh.projectdeadwood.my.id
```

Server components then fetch from there, and `next.config.ts` proxies the browser's `/api/*` (including the live `/api/events` stream) to the same host. Unset, the app reads its own API (production).

## Screens

| Route | Answers | Reads |
|---|---|---|
| `/` Overview | Does anything need me now (bot stalled, breaker open, one-sided position, indexer stalled, stale price oracle, unreadable venue)? Then what the bot did in a window (1h to all), per stock, and the latest cycles. | `health`, `status`, `indexer`, `markets`, `metrics`, `cycles`, `prices/oracle/latest` |
| `/markets` | One stock across its venues: mid vs reference, hook state, LP fee, bot balances, on-chain oracle age per chain; gap over time against the 0.60% round-trip fee line with the bot's trades and rejections as markers; pool price per chain vs the reference; recent swaps. | `markets`, `prices/gap`, `prices/pools`, `prices/reference`, `trades`, `cycles`, `swaps` |
| `/trades` | Every trade (live or dry run) with both legs, amounts, gas and explorer links. | `trades` |
| `/cycles` | Every cycle, filterable by outcome, stock and mode (GET form, so filtered views have URLs), paged with `before`. | `cycles` |
| `/cycles/[cycleId]` | One cycle in decision order: market, proposal, risk checks, costs (estimated vs actual), legs, inventory, timings. | `cycles/:id` |
| `/assistant` | The chat assistant ([docs/AI_SPEC.md](../docs/AI_SPEC.md)): anyone asks about the bot (guests without an account, kept per browser for 3 days); operators sign in to change the control settings, each change only after they click Confirm. Conversations are kept per user. `/login` signs in. | the read-only API, `control` (through the server) |
| `/api/control` | Not a screen: the control settings (minimum net profit, minimum gap, paused / focused chains), shown in **Bot Settings** on the Overview. `POST` changes them, server-only and with a token ([docs/CONTROL_API.md](../docs/CONTROL_API.md)). | `control` |
| `/inventory` | What the bot holds on each chain and what it is worth, plus how far the indexer is behind. | `inventory`, `indexer` |

The header shows bot health, mode, market session, breaker and a "Simulated prices" badge when the reference provider is the simulator. It listens to `/api/events` and refreshes the page when a cycle lands (at most every 5 s, paused while the tab is hidden).

Every section loads on its own: one failing endpoint shows an error in that panel, the rest of the page still renders.

The assistant is off until the server has `OPENROUTER_API_KEY`; changes also need `CONTROL_TOKEN`. Accounts:
`npm run users -w dashboard -- add <name> --role operator|viewer` (server: [deploy/README.md](../deploy/README.md),
"Chat assistant"). Locally, put your own key in `dashboard/.env.local` to try it.

## Code

- `lib/api/client.ts`: the only way screens get data (`api.*`, `settle()` for per-section errors). Within one render each URL is fetched once (React `cache`), so the header and the page share `/api/status` and `/api/health`. `lib/api/types.ts` re-uses the row types from `@equitymesh/db`.
- `lib/attention.ts`: the Overview's "needs attention" rules, pure and unit tested.
- `lib/types/cycle-record.ts` mirrors **schemaVersion 3** from `bot/src/log/cycleRecord.ts` (the full record behind `/api/cycles/:id`).

## Live motion

The Overview leads with the result (headline numbers), then the **Live Mesh**: each stock as one lane per chain, a dot per pool placed by its distance from the reference price (+/-5%), and a band for the gap between the cheapest and richest pool. Next to it, **On-Chain, Just Now** lists the latest noise pushes and bot swaps.

One rule: something moves only because the data changed (or the page just loaded). The page re-renders when a bot cycle lands (`/api/events`), and then:

- mesh dots and the gap band glide to their new place; a new trade sends a pulse from the buy chain to the sell chain (`components/live/mesh-hero.tsx`, data in `lib/mesh.ts`, unit tested)
- changed values flash green / red / neutral (`Flash`), headline numbers count to their new value (`RollingNumber`), new rows slide in
- the header ring fills over one 15 s cycle and restarts when the cycle arrives; the tab underline slides
- chart lines draw in once, the newest gap sample pulses, Markets opens on the last hour

All of it is CSS on transform / opacity (`app/globals.css`, "Live motion"), no animation library, and it is switched off under `prefers-reduced-motion`. Every animated value is also printed as text.

## Charts

Hand-built SVG, no chart library (`components/charts/`).

- **Gap over time** answers "did the bot act when the gap was wide?". The line is neutral gray; event markers use status colors plus a distinct shape each (dot, ring, cross, triangle), so color is never the only cue. Markers link to their cycle; hover or the arrow keys read the series.
- **Pool price by chain** draws each chain's 5-minute closes in its own color (validated with the dataviz palette script against the panel surface) and the reference as a thinner stepped line, named in the legend and the tooltip.
- **Price ladder** (cycle detail) puts the venue prices and the reference on one axis, with the traded pair in blue.
- **Table view**: each Markets chart has a "Show as a Table" disclosure (`chart-table.tsx`, a native `<details>`) listing every sample newest first, and the gap chart's marked cycles with links; the price ladder's table is the venue list under it.

On phones, wide tables become one block or two-line row per item (cycle log, venues, swaps, per stock, indexer) rather than scrolling sideways.

## Notes

- Tokens and primitives (`MeshMark`, `StatusIndicator`, `Metric`, `TechnicalLabel`) are copied from `landing/`. Extract a shared package once both apps settle.
- `ts-api-utils` is pinned to exactly `2.4.0` for the same reason as in `landing/`: typescript-eslint does not support the TypeScript 7 hoisted from `bot/` yet.
- No wallet. The pages are read-only; only the assistant can change bot settings, for a signed-in operator who confirms each change.
