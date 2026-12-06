# EquityMesh: AI Implementation Handoff and Full Architecture

Implementation handoff document, 5 December 2026. Status: build specification; not an implementation.

> **Note.** English translation of the team's Indonesian handoff document. It describes the **AI trade
> selector inside the bot** (an AI that chooses which trade the bot makes), which is **not built**. It is
> a different component from the chat assistant in [AI_SPEC.md](AI_SPEC.md), which only answers questions
> and changes control settings.

This document merges the initial backend architecture and the V2 update into a single reference. The main
design uses the existing router/hook; AgentVault is an additional option if on-chain enforcement of funds is
needed. Repository inspection findings keep the evidence limits of their sources. No application code change,
deployment, live bot activation or transaction was made in writing this document.

Guide for the receiving engineer: this document contains the combined architecture and the AI implementation
instructions. Start from sections 16 to 21 for the build goal, input/output schema, mapping to the existing
Proposal, cycle/executor integration points, task split and the demo checklist. Sections 1 to 15 contain the
design rationale and system boundaries. Everything is design, except code findings explicitly recorded as
inspection results.

## 1. Architecture decision

The AI may automate the choice of action, and the bot may execute it without human approval per trade, once
the operator enables the corresponding mode. A new contract is not required for automation. The MVP priority
keeps the existing contracts and adds an AI module to the existing bot backend.

New contracts are allowed when there is a concrete need. The most relevant option is EquityMeshAgentVault, to
limit the use of funds per chain on-chain. The vault's name and interface in this document are proposals; the
contract has not been written. A separate AI registry is not needed just to record decision hashes.

- The AI runs as a TypeScript module in the existing bot process / container.
- Inference uses an external model API. No AI container, vector database, queue service or model server for the team to operate.
- The existing Compose keeps feed, bot, indexer and api; the dashboard uses the existing API.
- The model only chooses among computed candidates, or WAIT / NO_ACTION. Code determines addresses, raw amounts, calldata, quotes, min-out and deadlines.
- Execution still goes through the existing risk engine and executor: one portfolio decision and at most one pair of transactions per cycle.
- The MVP uses the existing EVM router/hook. No new contract is needed to link a decision hash to a swap.
- Off-chain inference, on-chain action and an on-chain audit hash are three different things. This design gives no cryptographic proof that a given model made the inference or that its economic decision was right.

## 2. Existing evidence and inspection limits

According to the inspection notes in the V2 document of 5 December 2026, the following three files on the
default branch of azkawm/equitymesh-monorepo were inspected. Merging this document did not repeat the
repository inspection:

| Inspected file | Direct finding |
|---|---|
| `bot/src/cli/run.ts` | Repeating scheduler, non-overlapping cycles, executor, circuit breaker and `baselineStrategy`. Sending needs `DRY_RUN=false` and the `--live` flag. This file does not wire an AI selector yet. |
| `contracts/src/EquityMeshRouter.sol` | Non-upgradeable router. Anyone can call swap; input is pulled from the caller and output sent to the caller. Min-out and deadline are enforced. `modifyLiquidity` is owner-only. |
| `contracts/src/EquityMeshHook.sol` | Non-upgradeable hook; swap pause, actual-amount limits per pool, and an event tag from the first 32 bytes of hookData. It knows nothing about prices or cross-chain exposure. |

Source blob SHAs: run.ts `1469452b13edf631c9f0521e67af28c8531007e9`; router `a464d62d602e32980f90f437ce36dbc0b43f91fb`; hook `aabf9315fe6829f1084cc830548df2ef157d09a2`.

These findings confirm the bot's automation foundation and the initial compatibility of the swap path. They do
not prove that the whole repository has no AI code, that the deployment matches the latest source, or that all
implementation acceptance has passed. Details of other components come from the initial specification and
must be verified during implementation.

## 3. Scope of automation and authority

| Stage | Performed by | Target behaviour |
|---|---|---|
| Monitoring | Bot / feed code | Read prices, quotes, balances, costs and freshness periodically. |
| Building options | Deterministic candidate builder | Compute several sizes / routes and inventory projections. |
| Selection | AI selector | Choose a candidateId, WAIT or NO_ACTION from the options given. |
| Validation | Validator and risk engine | Check schema, policy, expiry, latest quote, balances and risk limits. |
| Execution | Executor and signer | Simulate, persist the plan, send transactions, then watch receipts. |
| Recovery | Deterministic state machine | Reconcile pending transactions, stop the cycle when needed, and bound retries. |
| Oversight | Operator | Sets the mandate, capital, mode, pause and the decision to resume after a failure. |

No human needs to approve each trade inside the mandate. The AI gets no private key, does not change the
mandate, does not make up calldata or addresses, and does not set raw amounts outside the candidates. Choosing
WAIT is a valid decision.

The AI runs as a TypeScript module in the bot service; inference goes through an external model API. The
backend process must keep running and have RPC / model connectivity for cycles to happen. Smart contracts do
not schedule themselves.

## 4. Deployment and backend integration

```mermaid
flowchart TD
    UI["Operator dashboard"] --> API["existing api: GET endpoints"]
    API --> DB[("existing SQLite")]
    subgraph HOST["Existing backend"]
        FEED["feed: reference prices"] --> BOT["bot: monitor, AI, risk, executor"]
        BOT --> DB
        IDX["indexer: events and receipts"] --> DB
    end
    BOT -->|"HTTPS: context and decision"| MODEL["External model API"]
    BOT -->|"RPC: read, simulate, send"| CHAIN["Router, PoolManager, Hook per chain"]
    CHAIN -->|"RPC logs"| IDX
```

Note: the AI / decision label on the bot is the proposed new component. Feed, DB, indexer, API, contracts and
the transaction flow come from the existing system. The database stores the full decision record; the
blockchain only stores a hash through the swap event.

The API stays read-only and gets neither private keys nor the model API key. The UI watches results; it does
not call the model or send transactions directly. Operator configuration stays with the existing server
mechanism. Dashboard approval / write controls need a separate authentication design and are outside this MVP.

## 5. Components inside the bot

```mermaid
flowchart TD
    LOOP["Existing scheduler: one active cycle"] --> SNAP["Snapshot of every asset and inventory"]
    SNAP --> BUILD["New candidate builder"]
    BUILD --> BASE["Deterministic baseline: comparison"]
    BUILD --> AI["New AI selector: one portfolio decision"]
    CTX["Mandate and structured history"] --> AI
    AI --> VALID["Schema, candidate ID, expiry validation"]
    VALID --> RISK["Existing risk engine: re-quote and mandate check"]
    RISK --> EXEC["Existing executor: simulate, sign, send"]
    EXEC --> REC["Reconciliation and DB audit"]
    BASE --> REC
    REC --> CTX
```

Responsibilities

| Component | Existing / new | Function |
|---|---|---|
| Monitor and feed | Existing | Prices, quotes, pool state, balances, timestamps, chain errors |
| Candidate builder | New | Candidates of several sizes / routes, costs, inventory projection, validity period |
| Portfolio context | New | Soft inventory targets, hard limits, shared capital, structured history |
| AI selector | New | Chooses a candidateId, WAIT or NO_ACTION; short reason and evidenceIds |
| Baseline | Existing, adapter extended | Comparison with equivalent inputs and candidates |
| Decision validator | New | Schema, candidate reference, snapshot / version, bounds, TTL |
| Risk engine | Existing, extended | Recompute critical values and hard limits independently |
| Executor | Existing, extended | Dynamic decision metadata, latest quote, transactions, partial failure |
| DB / indexer / API / UI | Existing, extended | Correlate decision, execution, event, result and comparison |

Soft inventory targets influence preference; they do not replace hard limits. The model must not change policy.
A demand forecast may only be used if an estimator and data support it; do not call a summary of history a
validated forecast.

## 6. Operating modes, configuration and failures

The AI modes below are proposed configuration; DRY_RUN and the `--live` flag already exist in the inspected
entry point.

| Mode | Chooses the action | Transactions |
|---|---|---|
| AI off / baseline | Existing strategy | Follows the existing DRY_RUN and live flag. |
| AI_SHADOW | Baseline acts; the AI is only evaluated | The AI sends no trades. If baseline live is on, the baseline can still send transactions. |
| AI_PRIMARY + dry run | AI | Validation and simulation; nothing sent. |
| AI_PRIMARY + live | AI | The executor may send automatically once every check passes. |

AI_PRIMARY live needs a finished AI integration, an available signer and capital, matching allowances, a valid
policy, a closed circuit breaker, and sending explicitly enabled by the operator. This document does not enable
those conditions.

Timeout, invalid response, unknown candidateId, stale quote or a risk engine rejection end without a trade. No
automatic fallback to the baseline without an explicit policy. If there is no relevant candidate, inference may
be skipped.

The circuit breaker must not be resumed by the model. The existing entry point has `--resume` as an operator
action; the new design must keep that separation of authority.

Configuration and failure handling

Proposed configuration: `AI_MODE=off|shadow|primary`; `AI_MODEL`; `AI_TIMEOUT_MS`; `AI_MAX_CALLS_PER_CYCLE`;
`AI_DAILY_BUDGET`; `AI_DECISION_TTL_MS`. Timeout / TTL values are set after measurement. The AI key goes into
server configuration mounted / injected into the bot only, never git or the public API.

- The existing scheduler does not overlap. Candidates for every stock are built first, then one model call and one portfolio decision. Shared capital is read again before execution.
- Only call the model when candidates / context change materially or the TTL has passed. Without a relevant candidate, skip inference.
- Crash before send: the record can be recovered without a tx. Crash after send: reconcile nonce / receipt before a new attempt; never re-broadcast blindly.
- Partial fill: keep the existing one bounded retry policy. A retry is a deterministic recovery action with a new risk check, not model improvisation; store the parent decisionId and a new execution attempt.
- A receipt / event hash is not enough for cross-chain finality. Define a confirmation policy per chain and reconciliation after a reorg.
- The existing DRY_RUN stays the default; this design does not enable a live bot or start a second price feed.

## 7. Transaction interaction sequence

```mermaid
sequenceDiagram
    participant B as Existing bot
    participant A as Model API
    participant R as Router per chain
    participant P as PoolManager and Hook
    participant D as Existing SQLite
    B->>B: Snapshot every market and build candidates
    B->>A: Candidates, mandate, history, snapshot ID
    A-->>B: candidateId or WAIT with evidenceIds
    B->>B: Validate the response and build the decisionId
    alt WAIT, invalid, or timeout
        B->>D: Store the decision and reason; no transaction
    else A candidate is chosen
        B->>B: Re-quote, hard risk checks, simulate both legs
        alt Risk or simulation rejected
            B->>D: Store the rejection; no transaction
        else Every check passes
            B->>D: Persist the decision and execution plan before sending
            B->>R: Swap on chain A with hookData decisionId
            B->>R: Swap on chain B with hookData decisionId
            R->>P: Swap and hook callback
            P-->>R: Result and EquityMeshSwap with tag
            R-->>B: Receipt and SwapExecuted
            B->>D: Tx hash, result per leg, inventory after
            Note over P,D: The existing indexer reads events over RPC and writes the DB
        end
    end
```

The diagram simplifies two networks and shows the execution path only after the risk check and simulation
pass. A risk rejection or failed simulation is recorded without sending. Router / PoolManager / hook are
separate deployments per chain. The executor may send both legs concurrently; that does not make cross-chain
settlement atomic. One leg can fail even when the initial simulation passed.

Both legs must pass simulation before the first transaction is sent. If the model call is slow, a quote must not
be assumed still valid. Re-quote and revalidate when risk changes materially; a stale decision ends as STALE or
goes into a new cycle.

## 8. Existing contracts and enforcement limits

| Contract | Role used | Not done by the contract |
|---|---|---|
| EquityMeshRouter | `swapExactInputSingle(key, zeroForOne, amountIn, minAmountOut, deadline, hookData)`; tokens pulled from the caller, min-out and deadline enforced | Does not verify the AI, total portfolio inventory or global profit |
| PoolManager | Processes swaps, settlement and the hook callback | Does not coordinate with other chains |
| EquityMeshHook | Pause, actual-amount limits per swap, and the `EquityMeshSwap` event with `executorTag` | Does not read the model or cross-chain prices; does not guarantee the tag's origin |
| Tokens and oracle | Balances / assets and price data per the existing integration | The oracle price is not an AI output the agent may modify |

`modifyLiquidity` on the router is owner-only. The bot does not automatically have the right to move LP
positions. Adding an LP strategy needs a dedicated authorization path; do not give the owner key to the model
or bot as a shortcut.

According to the repository, the existing contracts are non-upgradeable. Changing Solidity code does not update
old deployments. For the MVP, changes are backend and hookData metadata only. If new enforcement is needed
later, design deployment / migration separately; do not assume the existing hook can be swapped on old pools.

## 9. On-chain decision trail without a new contract

According to the snapshot described in the initial specification, the executor sends the constant tag
`equitymesh-baseline-bot`. The hook takes the first 32 bytes of hookData and emits them as `executorTag`.

Proposed replacement:

1. Build a DecisionEnvelope after the model's response passes validation: schemaVersion, cycleId, snapshotHash, candidatesHash, policyHash, strategyId, the actual modelId from the response when available, promptVersion, candidateId, reasonCode, short rationale, createdAt, expiresAt.
2. Use deterministic encoding with fixed field types and order. For JSON, define the canonicalization; every bigint becomes a raw integer string, timestamps UTC, and an explicit encoding version. Do not hash `JSON.stringify()` of an object with arbitrary field order.
3. Compute `decisionId = keccak256(canonicalDecisionEnvelope)` and persist the exact bytes and the DB record before sending.
4. Do the final quote, risk checks and simulation. Build a separate execution plan per leg: decisionId, chainId, router, poolId, direction, amountIn, minOut, deadline, attempt. Compute an executionHash for the final plan and store it locally. A re-quote / retry gives a new attempt / executionHash.
5. Send `hookData = abi.encode(bytes32 decisionId)` on both legs through the existing router.
6. The hook emits the decisionId as `executorTag`. The indexer links the event to the DB decision, chainId, tx hash, pool, router and the authenticated trader from SwapExecuted.
7. Verify the receipt and actual calldata against the execution plan before declaring a match. Retries, reorgs and a failed leg must stay visible as separate statuses.

The decision hash does not cover the final prices, which are not available when the AI chooses. That
difference is bridged by the execution plan and the transaction calldata, not by claiming the initial hash
proves every executed number.

Evidence limits: anyone can send a similar tag on a swap path that allows it. The tag is not authentication,
replay protection, proof of inference or permission to execute. The UI must match the contract address,
chain, receipt and expected trader. The transaction identity shows the signer; model metadata remains an
operator statement. An off-chain risk engine can be bypassed by a signer outside the bot process; full
enforcement over an institution's wallet needs a vault / smart-account policy in another phase.

WAIT / NO_ACTION / REJECTED are stored in the DB; no transaction is made just to record them. There is no
extra gas from a separate registry transaction, but the extra hookData still costs gas. The full rationale does
not need to be published on-chain.

## 10. Assessing the need for new contracts

| Option | Benefit | Limit | Recommendation |
|---|---|---|---|
| Backend AI + existing router/hook | Automation and an audit link with small changes | A signer can bypass the off-chain risk engine for funds it controls | Main MVP path. |
| New AgentVault per chain | Limits the use of funds held in the vault | New deployment, funding, executor integration, gas and testing | Optional if fund enforcement becomes a goal. |
| New DecisionRegistry | A standalone extra audit record | Adds no automation capability and proves no inference | Defer until there is a specific need. |
| Router / hook changes | Could add enforcement in the contract path | Existing deployments are non-upgradeable; a source change does not update them | Avoid for this scope. |

Recommendation: finish AI automation on the existing path first. If the demo goal also covers limiting the
agent's authority on-chain, add one AgentVault type on the chosen EVM chain. A vault is not a required addition
just so the product can be called agentic.

## 11. AgentVault option without changing existing contracts

```mermaid
flowchart TD
    OWNER["Operator or multisig"] -->|"Funds and policy"| VAULT["New AgentVault per chain"]
    EXEC["Authorized bot executor"] -->|"Typed swap request"| VAULT
    VAULT -->|"Calls the existing interface"| ROUTER["Existing EquityMeshRouter"]
    ROUTER --> POOL["Existing PoolManager and hook"]
    ROUTER -->|"Output back to the caller"| VAULT
    VAULT --> LOG["Vault audit event"]
```

Initial compatibility is supported by the router: input is pulled from `msg.sender` and output sent back to
`msg.sender`. If the vault calls the router, input and output funds are in the vault. The bot signer pays gas
and sends requests; it holds no withdraw / admin authority over the vault. The trader address on SwapExecuted
becomes the vault, not the bot's EOA; the indexer must adjust identity matching.

Proposed minimum specification:

- Owner / admin separate from the executor. Only the admin sets policy, replaces the executor or withdraws funds; the model receives none of these powers.
- Router / PoolManager addresses, full pool key, tokens and swap direction are checked against the approved configuration per chain. No arbitrary call, delegatecall, or free-recipient transfer for the executor.
- Limit amountIn per token per transaction and cumulative debit per token per time window. Define the window reset explicitly; raw amounts of different tokens are not summed into one USD limit.
- Apply a local inventory floor, request expiry, policyVersion, pause and reentrancy protection. A single-use nonce or requestId per vault / chain; a decisionId alone is not enough, because two legs / retries can share a decision.
- The vault builds the router call from a typed request. Approval only to the approved router; limit allowance to what the swap needs and clear the remainder as the supported tokens allow.
- Use conservative accounting of amountIn for the budget window, or compute the actual debit with consistent balance checks. Verify minimum output and balances after the swap; do not rely on events alone.
- Deadline and minAmountOut must be valid. If the executor can choose minOut freely, the parameter alone does not enforce a slippage limit. Independent slippage enforcement needs a trusted price reference with a freshness check and decimals handling, or an execution plan approved by a separate authority. Choose this design before claiming on-chain price protection.
- Emit an event binding decisionId, requestId / nonce, policyVersion, executor, router / pool and the execution result. The event authenticates the vault path, not the origin of the AI inference.

To prevent bypass of the vault's funds, the executor must have no withdraw path, arbitrary approval or admin.
Funds that stay in an EOA outside the vault are not protected by the vault policy. The admin keeps openly
declared authority.

The vault only enforces local conditions readable on that chain. Cross-chain capital / risk limits still need
off-chain coordination or an extra protocol. The vault does not automatically give a profit guarantee,
cross-chain atomicity, or price protection without an appropriate price design.

The vault is not given router ownership just to open `modifyLiquidity`. LP management stays a separate scope.
The supported ERC-20 behaviour must be defined; fee-on-transfer or rebasing tokens are not assumed compatible.

## 12. Cross-chain, inventory and Hedera risks

Two swaps on two chains are two separate transactions. Even when both are simulated before sending, one can
succeed while the other fails. Record PARTIAL, stop new decisions per policy, then run a bounded deterministic
recovery with revalidation. Do not repeat a broadcast without nonce / receipt reconciliation.

Inventory funds must be available on each chain. Inventory-based swap automation does not mean bridging
inventory, moving LP or full rebalancing is available. All three need additional strategy, permissions,
adapters and risk policy.

Hedera / SaucerSwap uses a separate adapter. A backend decisionId can be linked to a supported receipt / memo;
HCS is optional. Do not describe the EVM hook event or the EVM AgentVault here as an integrated Hedera feature.
Validate the Hedera ABI, authorization, tokens and settlement path before extending the vault there.

## 13. Data, API and dashboard

Add a new migration; do not edit a migration already in use.

| Proposed data | Contents |
|---|---|
| ai_decisions | decision_id, cycle_id, snapshot / candidates / policy hash, schema / prompt version, model, raw validated response, latency, usage, status, envelope bytes |
| decision_candidates | candidate_id and decision / cycle reference; quote / costs, inventory before / after, snapshot and expiry |
| decision_executions | decision_id, leg, attempt, execution_hash, final plan, chain / router / pool / trader, tx hash, status, receipt metadata |

Fit the table shapes to the existing schema; JSON records may hold full payloads. Use TEXT raw integers for
numbers that may exceed SQLite's integer range. The event key stays (chain_id, tx_hash, log_index).

Proposed GET API:

- `/api/decisions`: list of decisions and their status.
- `/api/decisions/[id]`: candidates, safe structured input, short reason, baseline comparison, hashes and execution.
- `/api/trades`: extended with decisionId and explorer links.

Public responses must avoid secrets, sensitive internal prompts and private customer mandate details. Define a
public subset; a full audit for operators needs authentication if it contains sensitive data.

The UI shows distinct facts: chosen by the AI, passed risk, simulated, sent, confirmed / finalized, PARTIAL or
HALTED. Simulated must not appear as a successful on-chain transaction.

Statuses to distinguish on the dashboard: SELECTED, RISK_REJECTED, SIMULATED, SUBMITTED, CONFIRMED / FINALIZED,
PARTIAL, HALTED and STALE.

## 14. File changes and implementation integration

| Area | Action |
|---|---|
| `bot/src/strategy/candidates.ts` (new) | Deterministic candidates from every market, several sizes and routes |
| `bot/src/ai/client.ts` (new) | Model API client, structured output, timeout, bounded retry, usage |
| `bot/src/ai/schema.ts` (new) | SELECT / WAIT / NO_ACTION decision schema and candidate reference validator |
| `bot/src/ai/portfolio.ts` (new) | Portfolio context and one decision over all candidates |
| `bot/src/ai/audit.ts` (new) | Canonical envelope, decisionId, executionHash, persistence |
| `bot/src/cycle.ts` | Separate per-market candidates from global selection; do not override the AI's choice with a highest-net sort |
| `bot/src/cli/run.ts` | Baseline / AI_SHADOW / AI_PRIMARY modes; inject configuration and the client |
| `bot/src/executor/executor.ts` | Dynamic decisionId metadata per execute; remove the global HOOK_DATA; match receipts with the per-attempt tag |
| `packages/db` + `bot/src/log` | Additional migration, decision records, persist-before-send, recovery status |
| `indexer/src/decode.ts` + queries | Use the existing executorTag for correlation; verify the trader from the router event |
| `dashboard/app/api` + UI | GET audit endpoints and a decision-versus-result view |
| docker-compose / config | Model API key available to the bot service only; no new service |
| Optional AgentVault: new contract + executor / indexer adapter | Vault / policy configuration per chain, allowance / funding, event decoder, and trader matching as the vault address |

According to the initial specification, the existing `choose()` maximizes net after evaluating each stock. In
AI_PRIMARY, a valid portfolio selector result must be used directly after the risk check. The baseline choice
is still recorded, not silently swapped in for the AI's choice.

No new Solidity ABI is needed for this hookData path. According to the initial specification, the indexer
already reads executorTag; what changes is the semantics, the correlation queries, and support for the old
constant tag for baseline history.

## 15. MVP scope, implementation stages and acceptance

The implementation order below combines the acceptance criteria of both documents:

1. Candidate builder, risk checks and audit persistence. Candidates have consistent IDs, exact raw values, and reproducible inventory projections. Validate the schema and candidate reference before a choice can affect execution.
2. AI_SHADOW. Test SELECT / WAIT / NO_ACTION, invalid IDs, out-of-schema responses, timeouts, cost and latency. The baseline stays primary. Shadow does not prove the realized counterfactual of AI actions that were not executed.
3. AI_PRIMARY dry run. Make sure the AI's choice is not overridden by `choose()`, shared capital is read again, stale quotes are rejected, hard limits apply, and both legs are simulated without sending.
4. AI_PRIMARY testnet live after operator activation. Verify selection, risk checks, sending, receipts and actual results with limited funds. Keep the live conditions and circuit breaker described above.
5. On-chain audit link. The same decisionId links both successful swaps; router receipt, hook tag, calldata, execution plan and expected trader match. Baseline constant-tag history stays readable.
6. Failure and recovery. Test one failed leg, model / RPC timeout, restart with a pending transaction, reorg, budget, circuit breaker and inventory limits through the bot path. Retries stay bounded and deterministic with a new risk check.
7. Dashboard. Distinguish shadow, simulated, submitted, confirmed / finalized, PARTIAL, HALTED and STALE; show the reason for choosing / rejecting and transaction links. A simulation is not presented as a successful execution.
8. AgentVault if chosen. Test authorization, bypass, replay / nonce, policy update, allowance, cumulative limits, inventory floor, pause, reentrancy, revert rollback and trader identity. Make sure the existing path still works. The vault implementation needs a contract review before use with real funds.
9. Benchmark. Compare a profit-only baseline, an inventory-aware baseline and the AI with equal inputs / scenarios. Measure results after costs, inventory readiness, execution quality, and inference cost / latency. Replay does not prove real-market benefit; any AI advantage must be measured.

Automation is done when: the scheduler can complete several cycles without a manual click per trade, the model
chooses the action, the risk engine can reject it, the executor sends only when allowed, and the dashboard shows
transaction evidence and appropriate failure handling. This is an acceptance target, not a claimed result.

The main MVP scope does not include verified inference / zkML, an AI registry contract, hook / router changes,
owner-only LP reallocation, automatic inventory bridging, or a public control API. AgentVault is the optional
extension described in section 11. Adding a REBALANCE strategy needs a separate execution path and risk policy;
SELECT / WAIT / NO_ACTION in this proposal does not provide that rebalancing path.

## 16. Start here: the AI engineer's goal and work boundaries

MVP target: the bot chooses one candidate from every market, considering the result after costs and inventory
readiness, or chooses WAIT / NO_ACTION. After validation, the backend uses the existing risk engine and executor
to swap. The agent must show that the model's choice affects the actual action; a model call that only writes a
reason for the baseline's choice does not meet the target.

Mandate priority: obey hard limits first, then consider expected net after costs, soft inventory targets and
execution stability. There is no guarantee of closing the price gap or of profit. Do not force trades so the demo
always produces a transaction.

Read sections 5 to 9 for the existing architecture and flow, sections 14 and 15 for changes and acceptance, then
sections 17 to 21 for the data contracts and build instructions. Section 11 is the optional vault extension;
finish AI_PRIMARY on the existing path first unless the team deliberately chooses the vault scope.

The details below are a proposed implementation specification. New helper / schema names are not existing APIs,
and the orchestration example is not paste-ready code. Fit imports and types to the checkout being worked on.
Keep public interfaces already in use as far as possible.

Additional code inspection for the handoff

The following files were read directly while writing the handoff, 5 December 2026. This complements the
inspection recorded in section 2.

| File | Fact that affects implementation | Blob SHA |
|---|---|---|
| `bot/src/cycle.ts` | `evaluateMarket()` calls `strategy.propose()` per market; `choose()` picks the APPROVED one with the highest net; `runCycle()` calls one executor. | `837c1715b6caef79c79a663129be6a8186bcdd8e` |
| `bot/src/strategy/types.ts` | `Proposal.action` is ARBITRAGE / WAIT / NO_ACTION; `quoteIn` uses bigint; the strategy currently receives one MarketSnapshot. | `8562794faf11ea1a8a71ad86be16471b3827e0a6` |
| `bot/src/strategy/baseline.ts` | The baseline computes size with a local mathematical model and live quotes. The word "model" in the baseline's comments is not an LLM integration. | `ca267987bfadc7c55ebc3662d0c5e12d6c744a76` |
| `bot/src/risk/riskEngine.ts` | `evaluateProposal()` re-quotes and checks the oracle, deviation, notional, inventory / gas, pause, hook limits, gross and min net. | `c872bd92929c8b3400c1a9a8ac33143d0ece9b02` |
| `bot/src/executor/executor.ts` | `execute()` re-quotes, simulates both legs, then sends concurrently; HOOK_DATA and receipt matching use the constant EXECUTOR_TAG. | `8d82dc08f5900ffcddd6ef1a59a1c139ae9388ad` |

Important limitation: the risk engine checks balances from the snapshot it receives. The executor quotes again
after the verdict, but the inspected code does not repeat the full profit / inventory checks with that new quote.
Because inference adds delay, a freshness gate alone is not enough. The implementation must refresh balances /
the snapshot before the final risk check and validate the economics of the final plan after the executor's
re-quote; if the plan changes materially, do not send.

## 17. Data contract for the candidate builder and the AI selector

Internal data and the model's view

Keep candidates in a backend-owned map: `candidateId -> { ticker, snapshotVersion, proposal, quoteDetails,
projectedInventory, expiresAt }`. `proposal` uses the existing `Proposal` type with action ARBITRAGE and bigint
values. The AI only receives the structured JSON projection it needs to choose; do not ask the model to return a
proposal, addresses or amounts.

A candidateId must be unique within the candidate set and bound to the same snapshot / route / size. A changed
candidate gets a new candidateId or candidatesHash. Include the candidate set version in the input and validate
the response, so IDs from an old cycle are not used.

| Input part | Minimum fields |
|---|---|
| Identity | schemaVersion, cycleId, snapshotId, candidatesHash, createdAt, expiresAt |
| Mandate | policyVersion / hash, hard limits, soft inventory targets, objective priority |
| Candidates | candidateId, ticker, buy / sell chainId, computed size, costs, estimated net, projected inventory, expiry |
| Evidence | IDs of structured facts for quotes, costs, freshness, inventory and history |
| History | Relevant cycle results, pending / unresolved transactions, circuit breaker status |

Every token amount comes with a raw integer string, symbol, decimals, chainId and the token identity from backend
configuration. Money / cost values use a stated unit and scale, e.g. quote-token raw units; do not add up
different assets without a consistent valuation. The backend uses bigint for computation and maps to strings only
at the JSON boundary. Unknown / null is distinct from zero.

Build several feasible candidate sizes, not just the baseline's one choice. Candidates may start from several
deterministic sizes under the applicable cap, then be quoted; routes only from venues already supported.
Candidates must have reproducible cost estimates and projected inventory. Set a limit on the number of candidates /
context so cost and latency stay under control. The model may weigh soft inventory targets; it must not loosen
policy so a candidate passes.

Model response, version 1

Use a discriminated union with runtime validation that rejects extra fields, not just a TypeScript assertion:

```ts
type AiChoiceV1 =
  | {
      schemaVersion: 1;
      action: "SELECT";
      snapshotId: string;
      candidatesHash: string;
      candidateId: string;
      reasonCode: "NET_AFTER_COSTS" | "INVENTORY_READINESS" | "BALANCED";
      rationale: string;
      evidenceIds: string[];
    }
  | {
      schemaVersion: 1;
      action: "WAIT" | "NO_ACTION";
      snapshotId: string;
      candidatesHash: string;
      candidateId: null;
      reasonCode: "PRESERVE_INVENTORY" | "UNCERTAIN" | "NO_SUITABLE_CANDIDATE";
      rationale: string;
      evidenceIds: string[];
    };
```

Illustrative output, not a trade recommendation:

```json
{
  "schemaVersion": 1,
  "action": "SELECT",
  "snapshotId": "snapshot-demo-001",
  "candidatesHash": "demo-candidate-set-hash",
  "candidateId": "candidate-demo-small",
  "reasonCode": "BALANCED",
  "rationale": "This trade keeps more inventory for the next cycle.",
  "evidenceIds": ["inventory-demo-001", "cost-demo-001"]
}
```

The hash strings in the example are placeholders; use the real canonical digest in the implementation.
snapshotId, candidatesHash, candidateId and evidenceIds must match the active cycle's context. The runtime schema
sets limits on rationale length, evidence count, payload size and enums, and rejects additional properties.
Unknown evidence is rejected. The reason is a short explanation, not chain-of-thought or proof that the model's
arithmetic is right.

WAIT means deliberately postponing in this cycle; NO_ACTION means choosing no action. The MVP needs no new
scheduler or a waitUntil from the model. The next cycle follows the existing scheduler. Caching / dedup may skip
inference when the context has not changed, but an expired old decision must not be executed.

Client and prompt

A server-side client takes the structured input, model ID, timeout and budget; it returns the private raw
response, the parse / validation result, the actual provider model ID when available, usage, latency and an error
category. Provider / model are chosen by configuration; this document does not lock a provider or library. Use
the SDK / HTTP client that fits the codebase and the provider's documentation at implementation time.

Short system prompt: choose exactly one candidate or WAIT / NO_ACTION; obey the mandate; use only the evidence
given; do not create transaction parameters; output schema version 1 with no extra prose. Separate system
instructions from market data. External text in the context is treated as data and gets no authority to change
policy.

Provider retries are bounded within the total timeout / budget; no unbounded agent loop. One portfolio decision
per cycle. Parse, validation, provider or budget errors produce an audit event / record and no trade in primary;
an error is not disguised as a valid model decision.

## 18. Integration with runCycle, Proposal and the existing executor

Orchestration changes

The existing `Strategy.propose(input)` takes one market. Putting the LLM call there would make selection
per market and still subject to the `choose()` sort. For this design, add a portfolio selector to the
`runCycle()` orchestration after candidates for every market are available.

The conceptual flow below names new helpers to be written, not existing signatures:

```
snapshot every market
run the breaker, market-hours, pending-transaction and data-quality gates
if mode off: run the existing baseline
build candidates for every market and the baseline comparison
if there is no relevant candidate: record NO_ACTION, no inference
call the selector once and validate the response
if shadow: record the AI; run the baseline path, without executing the AI's choice
if primary error / WAIT / NO_ACTION: record the result, no execution
resolve SELECT to the backend candidate; build the DecisionEnvelope and persist it
refresh balances / snapshot, quote and policy; existing evaluateProposal + portfolio checks
if rejected or stale: record the reason and stop
the executor prepares the final plan, revalidates and simulates both legs
persist the exact final plan before sending, or fail closed if persistence fails
send only if live mode is enabled; in dry run, record SIMULATED
reconcile receipts, per-leg status and post-trade inventory
```

Apply gating that needs no model before the provider call. Do not delay baseline transactions in shadow until
quotes are stale just to wait for the AI; the baseline still must pass risk / freshness checks. If the baseline
runs alongside the shadow evaluation, only the baseline has a send path, and the shadow evidence stays bound to
the initial snapshot.

Mapping AIChoice to Proposal

| Decision | Backend mapping |
|---|---|
| Valid SELECT | Take the ARBITRAGE proposal from the candidate map, set the AI strategyId version, a short rationale and contextUsed from valid evidence. Route / quoteIn / expected values stay owned by the candidate builder. |
| Valid WAIT | A WAIT proposal or WAIT outcome per the logging adapter; quoteIn and expected values do not become an order. The scheduler runs normally in the next cycle. |
| Valid NO_ACTION | Use the existing noAction helper or an equivalent record; the executor is not called. |
| Error / invalid response | NO_ACTION with a backend reasonCode such as AI_TIMEOUT / AI_INVALID_RESPONSE; store the error separately from the model's choice. |

The existing `evaluateProposal(proposal, market, policy, deps)` only accepts ARBITRAGE with a complete route and
size. Do not pass WAIT / NO_ACTION to that function. Prices / expected profit from the proposal stay untrusted;
keep the existing independent re-quote.

AI_PRIMARY does not run `choose()` to replace the chosen candidate with the highest net. The baseline comparison
may still use `choose()` in a separate baseline evaluation. If the AI's candidate is rejected by the final risk
check, the default cycle outcome is REJECTED / STALE, not automatically choosing another candidate without a new
decision.

Executor and contract path changes

The inspected existing signature:

```ts
execute(
  verdict: RiskVerdict,
  market: MarketSnapshot,
  venues?: ExecutionVenues,
): Promise<ExecutionResult>
```

Proposed integration: add a last metadata parameter or an optional field on the execution context for decisionId,
cycleId and persistence callbacks. Choose one form consistent with the repository's style; every existing caller /
test must still be served. The baseline caller may use the old tag. The AI caller must provide a valid decisionId;
do not silently fall back to the baseline tag if the AI metadata is missing.

Metadata must be carried per execution / per LegPlan, not as a mutable global on the executor instance. Propagate
it to `simulate()`, `sendAndWait()`, `retry()` and `explainRevert()`. A retry keeps the parent decisionId but gets
a new attempt / executionHash. The receipt matcher compares executorTag with the plan's tag, not the constant
EXECUTOR_TAG.

For the direct EVM path: the backend determines router / pool / direction from venue configuration, builds
`hookData = abi.encode(bytes32 decisionId)`, and still calls the existing `swapExactInputSingle`. The router pulls
tokens from the caller and sends output to the caller. The hook emits the tag; the indexer links the DB decision
with the router receipt, contract address, pool, chain and expected trader. The model does not call contracts
directly.

Add a checkpoint after the executor's final quote: update economics and inventory, make sure the policy still
holds, check TTL and pending state, and simulate both legs. The exact plan simulated must be the same one
persisted and sent. If the re-quote changes the choice's thesis materially, stop or start a new cycle; do not just
update numbers and send without risk revalidation.

Persist-before-send needs a callback hook in the executor or a prepare / execute split; writing to the DB only
after `execute()` finishes does not meet this need. Store the send intent / nonce needed for recovery, the tx hash
as soon as it is available, and the receipt later. An RPC failure or timeout while broadcasting can mean the
transaction status is unknown: reconcile before sending again. The existing in-flight map lives in memory and is
not enough for recovery after a restart.

The optional AgentVault needs more than hookData changes: token balance snapshots must read the vault, gas still
comes from the executor signer, simulation calls the vault, and the router's trader becomes the vault. A risk
engine that still assumes every balance is on the EOA must be adjusted before the vault path is used. The
SaucerSwap integration uses a separate existing branch; do not insert EVM hookData assumptions into that branch.

## 19. Configuration, status and implementation decisions

Settle the choices below at the start of the work. If a required value is missing / invalid, AI_PRIMARY must not
send transactions; baseline-off / dry run stays available per configuration.

| Parameter / decision | Rule |
|---|---|
| Provider, AI_MODEL, server credential | Provider / model through configuration; the secret only in the bot. Record the actual model when available. |
| Timeout, TTL and retry budget | Set after measuring the provider / RPC; the TTL accounts for inference, re-quote and simulation. Do not treat example values as production defaults. |
| AI_DAILY_BUDGET | State the currency / unit and reset period, e.g. USD per UTC day. This budget is for inference cost, separate from trading capital. Usage not yet final is reserved so retries cannot exceed it. |
| Candidate sizing and candidate count limit | Deterministic sizes per token unit and policy; several meaningful options without growing the context without limit. |
| Soft targets versus hard limits | Hard limits are enforceable by code; soft targets help selection. Do not change the existing minNetProfit to make the AI look more active. |
| Material change / freshness | Define tolerances for quote, inventory and expiry changes in the policy; stop when they are exceeded. |
| Confirmation / reorg | A policy per chain and recovery of pending / unknown, not treating the first receipt as a global finality guarantee. |
| Cross-chain demo and Hedera | State the venues supported in the chosen deployment; make sure the Hedera path works if it is claimed in the demo. |

Separate three status levels: the AI's choice, the existing cycle outcome, and the transaction attempt status. The
existing CycleOutcome has no SELECTED, SUBMITTED or FINALIZED; store those as decision / execution lifecycle rows or
add a schema explicitly. Do not put new strings into the existing type without a migration and consumer updates.

| Event | Suggested cycle outcome | Extra record |
|---|---|---|
| Model WAIT | WAIT | Valid response and evidence. |
| Timeout / invalid / budget | NO_ACTION | Backend reasonCode and the provider / validator error. |
| Candidate expired | STALE | Snapshot / candidate version and expiry. |
| Final risk rejected | REJECTED | Every check and the first failing reason. |
| Simulation only | SIMULATED | Final plan and simulation result; no tx hash. |
| Successful receipt for both legs | EXECUTED | Actual costs, tag and receipt; finality watched separately. |
| One leg not recovered | PARTIAL | Status per leg / attempt; the existing breaker policy. |
| Receipt timeout / unresolved | HALTED per the existing executor mapping | Tx hash / nonce when known, pending / unknown status; no blind retry. |

## 20. Work split and definition of done for the handoff

| Work package | Deliverable | Proof of done |
|---|---|---|
| A. Candidate builder | Portfolio candidates and inventory projection; adapter to the existing Proposal. | The same input produces the same candidates / hashes; units, routes, caps and bigint are exact. |
| B. AI client and schema | Provider client, prompt version, response parser, budget / timeout and usage. | Valid SELECT / WAIT; unknown IDs, extra fields, stale context, provider errors and invalid schema are rejected without a trade. |
| C. Orchestration | off / shadow / primary modes in the cycle / CLI and the baseline comparison. | One global decision; AI_PRIMARY is not overridden by `choose()`; shadow does not send the AI's choice. |
| D. Risk and executor | Fresh-state checks, plan metadata, dynamic hookData, persist-before-send and recovery. | Both legs simulated; the final plan checked; the same tag per decision and attempts recorded. |
| E. Audit / API / UI | Additive migration, decision / execution queries and correct statuses. | One decision can be traced from structured input to tx / receipt, or to the reason for no trade. |
| F. Evaluation and demo | Replay fixtures, a testnet run, cost / latency results and a comparison report. | Evidence that the AI's action affects the choice, and statistics reported honestly; no claim that the AI is better from one trade. |

Package B can start with fixtures, without funds or a signer. Packages C and D need coordination with the backend
engineer; AI integration is not just adding an API call to one file. If the team splits AI and backend work, agree
on the section 17 schema first, then the integration owner makes sure the end-to-end stays complete. There is no
need to wait for AgentVault to finish packages A to F on the existing path.

Key test scenarios:

1. Two valid candidates, A has the larger net, but the AI chooses B for inventory: in primary, B goes to risk / executor if it passes; A is only the baseline comparison. In shadow, baseline A may run and B is still not executed.
2. The model SELECTs a candidateId that does not exist, an expired response, a different snapshot, or fake evidence: no send call.
3. Provider timeout, budget used up, and a failed DB persist: no new primary transaction, the reason recorded on the media still available; do not pretend there is a DB record if the write failed.
4. Price / balance changes after inference or the final quote: risk revalidation rejects before sending if the policy is violated. The AI's choice does not override the rejection.
5. One simulation fails: no leg is sent. Two successful receipts: the decisionId matches and realized costs come from the actual results.
6. One leg fails, retry, restart while pending, and unknown broadcast: no double send, no unbounded model retry, and partial / unknown state stays visible.
7. Baseline off / AI off still works; old constant tags are readable; the API leaks no secrets or private mandates.

Use a deterministic selector fixture in integration tests so choice scenarios are reproducible, then add a separate
provider smoke test. A fixture is not proof that the live model was called. A live demo must store the model /
provider usage and the actual decision, not a rationale written after the trade.

## 21. Handover checklist and demo example

The engineer hands over code, additive migrations, an example configuration without secrets, fixtures / tests,
instructions for running dry run / shadow / primary with the correct package scripts, and a list of limits not yet
supported. Do not copy new commands into the README before verifying them against the actual checkout's
package.json.

Acceptance demo flow: the operator opens the dashboard, the bot reads one price gap, the candidate builder produces
several options, the model chooses one or WAIT, the risk engine shows the check results, then the executor shows a
simulation or a transaction depending on the mode. For a successful testnet transaction, the dashboard links the
decisionId to the explorer and the status of both legs. The operator does not need to press approve for each trade
within the mandate.

The goal under test is automatic, auditable selection and execution, with inventory awareness and clear costs.
Gap improvement, profit and an advantage over the baseline are measured from results; none of the three is an
architecture assumption.

## 22. Sources and references

This document merges two user sources: `EquityMesh_AI_Architecture.md` (the initial specification) and
`EquityMesh_AI_Architecture_V2.md` (the automation explanation and vault option). All the architecture material
needed is in this document; the two sources do not need to be opened to understand the design.

- The EquityMesh repository.
- The bot entry point.
- The existing router.
- The existing hook.
- Cycle, Strategy types, Baseline, Risk engine and Executor.
- Local snapshot files referenced by the initial specification: `README.md`; `docker-compose.yml`; `bot/src/cycle.ts`; `bot/src/executor/executor.ts`; `indexer/src/decode.ts`; `packages/db/src/schema.ts`.
- Uniswap v4 hooks.
- Agentic Markets partner prizes.

The initial document noted that the Hedera Smartest DeFi Agent track asks for an AI that decides and executes DeFi
actions on Hedera, not LLM inference inside Solidity. That note comes from the initial source and was not
re-verified during the merge. The EVM audit diagram here does not automatically satisfy a Hedera action.

File references use the default branch, which can change; the blob SHAs in section 2 show the inspected versions
recorded in V2. The additional code inspection for the handoff is recorded in section 16. This document does not
confirm deployment addresses / bytecode, does not test the implementation, and does not update any feature status
to done.
