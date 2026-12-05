# landing/

Public landing page for EquityMesh. Next.js 16 (App Router), TypeScript, Tailwind CSS 4, SVG. No backend, no wallet, no network calls from the page.

```shell
npm install              # from the repo root (npm workspaces)
npm run landing:dev      # http://localhost:3000
npm run build -w landing
npm run test -w landing  # demo math + state machine
npm run lint -w landing
npm run typecheck -w landing
npm run export -w landing  # static copy in landing/out/ (plain HTML/CSS/JS)
```

## Docker

The static export runs in unprivileged nginx (`landing/Dockerfile`, `landing/nginx.conf`), capped at 1 CPU / 2 GB. It sits behind the `landing` compose profile, so the backend deploy (`deploy/deploy.sh`, which only pulls the backend image) never starts it:

```shell
docker compose --profile landing up -d --build landing   # http://127.0.0.1:3002

# with the public URLs baked into the static files (or put them in .env next to docker-compose.yml)
SITE_URL=https://… LANDING_APP_URL=https://… docker compose --profile landing up -d --build landing
```

## Where things live

| Path | What |
|---|---|
| `lib/landing-content.ts` | Every piece of public copy, every link, module status. Edit copy here, not in components. |
| `lib/demo/amm.ts` | Constant-product math. All demo figures are computed, none are typed in. |
| `lib/demo/scenarios.ts` | The three demo scenarios (profitable, stale reference, partial) and the demo policy. |
| `lib/demo/state-machine.ts` | `idle → observing → evaluating → approved/rejected → executing → completed/partial` |
| `components/landing/` | One file per page section. Only `navigation`, `market-mesh`, `protocol-flow` and `agent-demo` are client components. |
| `components/ui/` | `SectionHeading`, `TechnicalLabel`, `StatusIndicator`, `TerminalPanel`, `Metric`, `MeshMark`, `AppCta`, `Reveal`. |

## Implemented vs planned

| Item | Status | Notes |
|---|---|---|
| All page sections from the brief (P0 + developer section) | Implemented | |
| Agent demo, three scenarios | Implemented | Local simulation only. Values come from `amm.ts`, covered by `demo.test.ts`. |
| Testnet evidence block | Implemented | Real trade from `docs/ARCHITECTURE.md` §3.5, with explorer links. Previous mUSD deployment. |
| OG image, favicon | Implemented | Generated from the mesh motif (`app/opengraph-image.tsx`, `app/icon.svg`). |
| "Launch App" | Ready, needs the dashboard's URL | Set `NEXT_PUBLIC_APP_URL=https://…` at build time (Docker: `LANDING_APP_URL`, see below). Unset, it renders as "Coming soon"; an invalid URL fails the build. |
| Issuer portal, agent console | Planned | Render as "Coming soon". |
| Testnet evidence + "Live From the Bot" | Implemented | The trade shown is the current deployment's live NVDA trade (2026-12-04); its JSON record and both transactions are linked. The live panel reads `/api/status`, `/api/health` and the latest live trade from the public API in the browser every 60 s (paused while hidden) and says "unavailable" on any failure. Its link reads "Open Dashboard" when `NEXT_PUBLIC_APP_URL` is set, else "API Docs". `NEXT_PUBLIC_API_URL` overrides the API (default: the public deployment). |
| Canonical URL, `metadataBase`, sitemap, robots | Implemented, needs a domain | Set `SITE_URL=https://your.domain` at build time (Vercel's production domain is picked up automatically). Without it there is no canonical tag, the sitemap is empty, and OG URLs resolve against localhost, so always set it for a deploy. |
| Final logo | Planned | `MeshMark` is the working mark described in the brief, not a final logo. |
| Live testnet data on the page | Not planned for this phase | |

## Notes

- Dark only, on purpose: the brief's palette and an operator/developer audience. There is no light theme to break.
- Motion: GSAP (`lib/gsap.ts`) drives two things only, the hero mesh build-in (`market-mesh.tsx`) and the scroll-scrubbed pipeline line (`pipeline-flow.tsx`). Everything else is CSS: the H1 line reveal, section reveals, step/trace/status swaps, press feedback, and the frosted nav (`globals.css`). No pinning, no scroll hijacking.
- `prefers-reduced-motion`: the hero mesh shows a static before/after summary, section reveals and all CSS motion are off, GSAP never runs, and the demo prints the full trace at once. `prefers-reduced-transparency` makes the nav solid.
- `ts-api-utils@2.4.0` is pinned here so npm nests it under `landing/` and it resolves this workspace's TypeScript 6. The root hoists TypeScript 7 (from `bot/`), which typescript-eslint does not support yet. Remove the pin when typescript-eslint supports TS 7.
