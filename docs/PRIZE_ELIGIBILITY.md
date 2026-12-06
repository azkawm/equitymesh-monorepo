# Prize eligibility tracker: ETHGlobal Agentic Markets 2026

Checked 2026-12-06 around 15:00 UTC against the repo (`main` at `efaf2b6` plus the `docs/submission` branch) and the
live API. Status: ✅ met · ⚠️ partly or needs a check · ❌ not met · ❓ cannot be checked from here.

**Requirement sources.** Uniswap: the prize text the team received. ENS, Hedera and ETHGlobal: **not the official
pages** (we could not find them); they come from other teams' READMEs and from ENS prizes at other 2026 ETHGlobal
events. Replace them with the official wording before relying on this.

**Deadline: unconfirmed.** One source says the event ends 7 Dec 00:00 Thai time (6 Dec 17:00 UTC); the ENS DAO
newsletter says the hackathon runs Dec 3 to 10. Check the event page.

## Summary

| Track | Verdict | Blocking items |
|---|---|---|
| Uniswap: Build with Uniswap | ⚠️ ready once merged | FEEDBACK.md on `main` (confirmed by the team); feedback form submitted |
| ENS | ⚠️ likely eligible | Demo video; the official prize wording |
| Hedera: Smartest DeFi Agent | ⚠️ depends on wording | Whether the agent must choose trades with AI (ours does not yet) |
| Hedera: Most Profitable Agent | ❌ not eligible | Revenue must come from outside counterparties; ours comes from our own noise trader |
| ETHGlobal finalist | ⚠️ | Demo video; submission form |

## Uniswap: Build with Uniswap (source: official prize text)

| Requirement | Status | Evidence / action |
|---|---|---|
| Public GitHub repository | ✅ | https://github.com/azkawm/equitymesh-monorepo (PUBLIC) |
| Open-source code | ⚠️ | `LICENSE` (MIT) added on `docs/submission`; merge it |
| Direct Uniswap v4 integration | ✅ | Own hook and router on the v4 `PoolManager` on 3 chains; 296 live trades through them |
| `FEEDBACK.md` | ⚠️ | Confirmed by the team on 2026-12-06 (price ↔ `sqrtPriceX96` ↔ tick, `uint128` liquidity sizing, and the rest); on `docs/submission`, merge it |
| Developer Feedback Form with the link to `FEEDBACK.md` | ❌ | Team submits at https://developers.uniswap.org/hackathon-feedback with `https://github.com/azkawm/equitymesh-monorepo/blob/main/FEEDBACK.md` |
| README points to contracts and lines of code | ⚠️ | "Uniswap v4 integration (where to look)" section with permalinks and addresses on `docs/submission`; merge it |

## ENS (source: ENS prizes at other 2026 ETHGlobal events)

| Likely requirement | Status | Evidence / action |
|---|---|---|
| Built on ENSv2 on Sepolia | ✅ | `equitymesh.eth` registered 2026-12-06 (`ens/deployment.json`) |
| ENS central to the product, not cosmetic (agent identity, discovery) | ✅ | Four agent sub-names with `agent-context` / `agent-endpoint`; the bot's wallet may write only its own `equitymesh.status` (Enhanced Access Control) |
| No hard-coded values | ✅ | Dashboard `/agents` and `/api/agents` resolve the fleet from ENS at request time (`dashboard/lib/server/ens.ts`) |
| Code written for ENS | ✅ | `ens/setup.ts`, `bot/src/ens/status.ts`, `dashboard/lib/server/ens.ts` |
| The bot publishes its status | ✅ | Agents page showed "published by the agent itself, 4m ago" on 2026-12-06 |
| Video or live demo link | ❌ | Record the demo video |

## Hedera: Smartest DeFi Agent (source: third-party summaries)

| Likely requirement | Status | Evidence / action |
|---|---|---|
| Agent makes and executes at least one DeFi action on testnet | ✅ | 11 live trades with a confirmed Hedera leg on 2026-12-06, e.g. cycle `29298c05` ([HashScan](https://hashscan.io/testnet/transaction/0xb78b17097f561c13a3bd8f8e0285b4e959992710ca7691892815081e84f6ec8e)) |
| Guardrails | ✅ | Eight risk checks per trade, stored in `/api/cycles/:id`; circuit breaker; operator-confirmed setting changes |
| Public README | ✅ | README, `hedera/README.md` |
| The agent decides with AI | ❌ / ❓ | `strategy: baseline-v1`; AI trade selection is planned (`docs/AI_HANDOFF.md`). Eligible only if the official wording does not require AI decisions |
| Still trading on Hedera | ⚠️ | No Hedera trade since 12:39 UTC; check the bot's HBAR balance (a swap costs about 0.7 HBAR) |

## Hedera: Most Profitable Agent (source: third-party summaries)

| Likely requirement | Status | Evidence |
|---|---|---|
| Income from counterparties outside the team | ❌ | The gaps the bot trades are opened by our own noise trader |
| Agent earns and spends its own funds, ledger on HashScan | ⚠️ | The bot has its own Hedera account (`0.0.11757645`), but its profit is in mock tokens |

## ETHGlobal submission and finalist (source: other ETHGlobal events)

| Likely requirement | Status | Evidence / action |
|---|---|---|
| Working demo | ✅ | Dashboard, landing page and API are live |
| Demo video (2 to 4 min, 720p or better, not sped up) | ❌ | Record it; link it in `SUBMISSION.md` |
| Project write-up | ⚠️ | `SUBMISSION.md` on `docs/submission`; Hedera section waits for the team's decision |
| Public code | ✅ | Repo is public |

## Open actions, in order

1. Confirm the deadline and the official prize wording (ENS, Hedera).
2. Merge `docs/submission` (LICENSE, FEEDBACK.md confirmed, README section, SUBMISSION.md, this tracker).
3. Submit the Uniswap Developer Feedback Form with the `FEEDBACK.md` link on `main`.
4. Record the demo video and add the link to `SUBMISSION.md`.
5. Decide the Hedera track from the official wording; check the bot's HBAR balance.
6. Cleanup (backend, deploys on merge): `/api/trades` can return invalid JSON (raw newline in `revertReason`).
