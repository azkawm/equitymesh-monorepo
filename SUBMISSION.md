# EquityMesh: ETHGlobal Agentic Markets 2026 submission

## Project name

EquityMesh

## Short description

An agent that keeps a tokenized stock at one price across chains, trading the gap inside the issuer's limits.

## Description

Tokenized stocks are starting to trade on many chains at once, and each chain becomes its own market with its own
price. EquityMesh is the liquidity agent for the issuer of such a stock. It watches the stock's pools on every chain,
trades the gap between the cheapest and the richest pool when the gap is worth more than fees and gas, and records
every decision with the checks behind it.

Autonomy is bounded on purpose. A rule-based bot proposes trades; a deterministic risk gate with eight checks decides
(oracle freshness, pool vs oracle deviation, size, inventory, the hook's pause state and swap caps, gross edge after
LP fees, net profit over the minimum). An AI assistant answers operators' questions from live data and proposes
setting changes (minimum profit, minimum gap, pausing or focusing chains), and nothing changes until a person clicks
Confirm. AI trade selection is the next step; today every trade comes from the deterministic baseline.

It runs today on four testnets: Base Sepolia, Unichain Sepolia and Ethereum Sepolia on Uniswap v4 with our own hook
and router, and Hedera testnet on SaucerSwap V2. As of 2026-12-06 14:48 UTC: 296 live cross-chain trades, 99.6% went
through, and the average gap between the cheapest and richest pool fell from 3.20% before a trade to 1.07% after.
The tokens are testnet mocks, and the gaps are opened by our own noise trader so the agent has something to trade.

## How it's made

- **Contracts (Solidity, Foundry):** `EquityMeshHook`, a small non-upgradeable Uniswap v4 hook: only the issuer can
  create pools with it, swaps can be paused without trapping liquidity, and `afterSwap` caps each swap on the amounts
  actually swapped and emits a tagged event. `EquityMeshRouter` swaps through `unlock` with `minAmountOut` and a
  deadline enforced on-chain. Stock tokens implement ERC-8056 (Scaled UI Amount), so a split changes the displayed
  amount and never the raw balances pools use. The hook address is mined for its permission flags.
- **Hedera:** native HTS tokens (8 decimals, converted at the boundary), a SaucerSwap V2 pool for NVDA, and an ERC-8056
  companion contract. SaucerSwap's quoter cannot quote tokens it is not associated with, so the bot quotes by
  simulating the router swap from the trader.
- **Bot (TypeScript, viem):** monitor (v4 `StateView`, `V4Quoter`, SaucerSwap), strategy (size net of fees and gas),
  risk gate, executor with a failed-leg policy and a circuit breaker. Every cycle is stored in SQLite.
- **ENS (ENSv2, Ethereum Sepolia):** `equitymesh.eth` is the agent fleet; `bot`, `assistant`, `noise` and `feed` are
  sub-names in our own sub-registry. Each resolves to the agent's wallet and carries `agent-context` and
  `agent-endpoint` records (ENSIP-26 draft). With Enhanced Access Control the bot's wallet may write one record, its
  own `equitymesh.status`, and nothing else. The dashboard reads the fleet from ENS at request time.
- **AI assistant:** an OpenRouter model with read tools over our public API and change tools that only queue a
  proposal; the control API enforces hard limits and logs who changed what and why.
- **Apps:** a Next.js dashboard and read-only API, a landing page, and a price feed that pushes reference prices to a
  PriceOracle on each chain. Docker Compose on one server, CI/CD with automatic rollback.

## Prize tracks

### Uniswap: Build with Uniswap

- Public, MIT-licensed repo: https://github.com/azkawm/equitymesh-monorepo
- Direct v4 integration, contracts and lines: [README → Uniswap v4 integration](README.md#uniswap-v4-integration-where-to-look)
- Developer feedback: [`FEEDBACK.md`](FEEDBACK.md), also submitted through the Uniswap Developer Feedback Form

### ENS

- `equitymesh.eth` and its four agent sub-names on ENSv2 (Sepolia), with agent records and a delegated status record
  the bot writes itself: [`docs/ENS.md`](docs/ENS.md), live at https://app-equitymesh.projectdeadwood.my.id/agents
- Explorer: https://sepolia.explorer.ens.domains/name/equitymesh.eth

### Hedera

> **For the team to decide** once the official prize wording is checked. What we can show: 11 live trades with a
> confirmed Hedera leg on 2026-12-06, for example cycle `29298c05` (bought on Ethereum Sepolia, sold on SaucerSwap V2:
> [HashScan](https://hashscan.io/testnet/transaction/0xb78b17097f561c13a3bd8f8e0285b4e959992710ca7691892815081e84f6ec8e)),
> each with its risk checks in `/api/cycles/:id`. What we cannot claim: the AI does not choose trades yet, and the
> profit comes from our own noise trader, not from outside counterparties.

## Links

- Code: https://github.com/azkawm/equitymesh-monorepo
- Live dashboard: https://app-equitymesh.projectdeadwood.my.id
- Landing page: https://equitymesh.projectdeadwood.my.id
- Read-only API: https://api-equitymesh.projectdeadwood.my.id (`/api/status`, `/api/metrics`, `/api/trades`, `/api/agents`)
- Pitch deck: [`docs/deck/index.html`](docs/deck/index.html)
- Demo video: _to add_
