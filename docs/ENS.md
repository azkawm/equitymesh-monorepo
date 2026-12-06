# ENS: names for the EquityMesh agents

EquityMesh is run by a small fleet of agents that trade on-chain. ENS gives each of them a name
others can **find, verify and pay**, and lets the bot keep one record about itself up to date.
Everything is on **ENSv2, Ethereum Sepolia**.

```
equitymesh.eth                  the fleet: lists its agents in a record
├── bot.equitymesh.eth          arbitrage bot      wallet 0xd94C…47E0   publishes its own status
├── assistant.equitymesh.eth    chat assistant     no wallet            endpoint: /assistant
├── noise.equitymesh.eth        noise trader       wallet 0x4d75…E4f5
└── feed.equitymesh.eth         price feed         wallet 0x247E…1285
```

Live: https://app-equitymesh.projectdeadwood.my.id/agents (read from ENS at request time) ·
JSON: https://api-equitymesh.projectdeadwood.my.id/api/agents ·
ENS explorer: https://sepolia.explorer.ens.domains/name/equitymesh.eth

## What ENS does here

| ENS feature | How EquityMesh uses it |
|---|---|
| **A name that resolves** | Each agent's name resolves to the wallet it trades with (`addr`, also set as the default for every EVM chain, since the same wallet trades on all of them). `getEnsAddress("bot.equitymesh.eth")` works with any ENS library. |
| **The fleet as a subtree** | The agents are owned sub-names in our own sub-registry under `equitymesh.eth` (ENSv2 `UserRegistry`). The fleet name lists them in its `equitymesh.agents` text record, so adding an agent is: register a sub-name, write its records, add it to that list. No app change. |
| **Agent records** (ENSIP-26 draft) | Every agent has `agent-context` (what it does, for other agents) and `agent-endpoint[web]` (where to reach it), plus `description`, `url` and `class = Agent` (ENSIP-27 draft). |
| **Enhanced Access Control** | `bot.equitymesh.eth` has its own resolver. The **bot's wallet** holds the role to set one text key there, `equitymesh.status`, and nothing else: it cannot change its address, its description or any other record, and no other wallet can write its status. The bot uses that right to publish its own status (mode, chains it is trading, realized net and trades in 24 h, last trade). |
| **No hard-coded identities** | The dashboard's Agents page, `/api/agents` and the names in "On-Chain, Just Now" on the Overview are resolved from ENS. The apps know one thing: the fleet's name. |

## Records

On `equitymesh.eth`: `addr` (owner), `description`, `url`, `agent-context`, and
`equitymesh.agents = bot,assistant,noise,feed`.

On each agent:

| Key | Standard | Example (bot) |
|---|---|---|
| `addr` (60 and the EVM default) | ENSIP-1 / 9 / 19 | `0xd94C52bC2aBf91984b37A00C00cB77646edc47E0` |
| `description`, `url` | ENSIP-5 | what it does, the dashboard |
| `class` | ENSIP-27 (draft) | `Agent` |
| `agent-context` | ENSIP-26 (draft) | Markdown: what it trades, its read-only API, that it takes no orders |
| `agent-endpoint[web]` | ENSIP-26 (draft) | `https://api-equitymesh.projectdeadwood.my.id/api/status` |
| `equitymesh.role`, `equitymesh.chains` | ours | `arbitrage`, `84532,1301,11155111,296` |
| `equitymesh.hedera-account` | ours | `0.0.11757645` |
| `equitymesh.status` | ours, **written by the bot itself** | `{"at":"…","mode":"LIVE","chains":[…],"realizedNet24h":"277.98","trades24h":9,"lastTrade":{…}}` |

## Contracts (Sepolia)

Addresses are in [`ens/deployment.json`](../ens/deployment.json) (with every transaction hash):
sub-registry `0x8B02B5e06E3037d49e47ce9E6cD7F22BA63f7848`, fleet resolver
`0x0002CfAd7fA6381F95b25B76C72FbE2F1311D807`, bot resolver `0xf10642054e7345286941ed34764B0e7dc2c8b022`.
ENSv2 itself: `packages/core/src/ens.ts` (`ENSV2_SEPOLIA`).

Why the bot has its own resolver: ENSv2 scopes a resolver role to a record key, not to a name, so a
role holder can write that key on every name the resolver serves. A separate resolver makes the
bot's right cover its own name only. Checked on-chain after setup: the bot's wallet may set
`equitymesh.status`; setting `description` or the address reverts; another wallet setting the status
reverts.

## Code

| What | Where |
|---|---|
| Register the fleet, sub-names, records, the delegation (resumable, simulates before sending) | [`ens/setup.ts`](../ens/setup.ts): `npm run ens:plan`, `npm run ens:setup -- --send` |
| Record keys, ENSv2 addresses, types | `packages/core/src/ens.ts` |
| Reading the fleet from ENS (cached 60 s) | `dashboard/lib/server/ens.ts`, `GET /api/agents`, `dashboard/app/agents/page.tsx` |
| The bot publishing its status | `bot/src/ens/status.ts` (between cycles, at most every 10 min, only when it changed or after an hour) |

## Operating it

- **Publishing is off by default.** Add `ENS_STATUS=on` to `ops.env` on the server and run
  `docker compose up -d bot`. Each update is one small Sepolia transaction from the bot's wallet.
  `ENS_STATUS_INTERVAL_SEC` (default 600) limits how often.
- **Registering or changing records** uses the deployer wallet, which also signs the price feed's
  pushes on Sepolia: stop the `feed` service while `ens:setup -- --send` runs, start it afterwards.
- **A new agent**: add it to `AGENTS` in `ens/setup.ts` and run the setup again (it skips what is done).
- The name is registered for one year (paid in Sepolia's free MockUSDC).

## Not done

- Link to an on-chain agent registry (ERC-8004, ENSIP-25 `agent-registration[…]`).
- Owned accounts with signed consent (ENSIP-28) and `payment-preference` (ENSIP-31): both are ENSIP-24
  data records; the resolver supports them (`setData`), we have not written them.
- MCP / A2A endpoints: the agents expose HTTP only, so only `agent-endpoint[web]` is set.
- Primary names (reverse resolution) for the wallets.
