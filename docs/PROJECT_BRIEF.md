# EquityMesh --- Project Brief

**Status:** Hackathon concept / early design\
**Category:** B2B Web3 infrastructure; cross-chain arbitrage for
tokenized stocks\
**Core principle:** AI proposes; deterministic risk controls validate;
an executor performs approved actions.

## 1. Executive summary

EquityMesh is proposed infrastructure for detecting and attempting to
capture market inefficiencies in tokenized stocks traded across multiple
blockchain networks. The same tokenized stock---or economically
equivalent representations of the same underlying asset---may trade at
different prices or with different pool depths across venues.

EquityMesh monitors markets, evaluates whether a price difference
appears executable after costs and risk, and enables independent bots or
liquidity providers to execute eligible opportunities.

The project is not simply a liquidity rebalancer. **The primary goal is
market-inefficiency discovery and capture.** Rebalancing may be a
supporting strategy.

## 2. Problem

Liquidity for tokenized stocks can be fragmented across chains and
venues. This may create: - Price differences between markets
representing the same or equivalent asset - Uneven pool depth and
slippage - Apparent opportunities that disappear after gas, swap fees,
bridge costs, or execution risk - Operational difficulty for independent
operators monitoring multiple markets

A displayed price difference is not automatically an executable
arbitrage opportunity. The system must consider asset equivalence,
available depth, costs, timing, and execution risk.

## 3. Proposed solution

1.  An issuer or platform registers an eligible tokenized stock.
2.  EquityMesh checks eligibility criteria. The concept has discussed
    minimum aggregate tokenized market capitalization across chains and
    minimum liquidity depth; exact thresholds and verification are
    undecided.
3.  Monitoring collects market and execution data from supported chains
    and venues.
4.  An AI strategy agent evaluates candidate actions: `ARBITRAGE`,
    `REBALANCE`, or `NO_ACTION`.
5.  A deterministic risk engine validates the proposal using fixed
    policies and fresh estimates.
6.  An executor bot simulates and, if approved, submits the transaction
    or transaction sequence.
7.  The system records outcomes and compares them with estimates.

## 4. Users and positioning

### Initial focus: B2B infrastructure

EquityMesh is not initially a retail trading app.

  -----------------------------------------------------------------------
  Stakeholder                         Potential role
  ----------------------------------- -----------------------------------
  Tokenized-stock issuer/platform     Registers eligible assets; may
                                      integrate or support market access

  Liquidity provider (LP)             Supplies capital and may benefit
                                      from improved market connectivity
                                      or execution opportunities

  Bot operator                        Runs an independent strategy and
                                      uses EquityMesh data or execution
                                      infrastructure

  EquityMesh                          Provides monitoring, opportunity
                                      evaluation, policy checks, and
                                      execution integrations

  Trader                              May indirectly benefit from better
                                      price consistency or liquidity
  -----------------------------------------------------------------------

The paying customer is not yet validated. Issuers/platforms may be
integration partners; LPs or bot operators may be direct users capturing
arbitrage profits.

**Positioning statement:** EquityMesh is cross-chain arbitrage
infrastructure for tokenized stocks, designed to help independent
operators detect and attempt to execute market inefficiencies under
auditable risk controls.

## 5. Components and responsibilities

### Market-data and monitoring layer

Collects pool prices and depth, token/pool identifiers, swap quotes,
estimated slippage, gas costs, bridge status when relevant, and data
timestamps.

### AI strategy agent

Evaluates market state and proposes a structured strategy, such as
arbitrage, rebalancing, or no action. It may provide rationale and
expected outcome. Its explanation is for transparency, not proof of
safety or profitability.

### Deterministic risk engine

Normally non-AI code that applies explicit policies and independently
recalculates critical values. Checks may include: - Asset and chain
allowlists - Maximum trade size and exposure - Data freshness - Slippage
limits - Minimum expected net profit after costs - Bridge/venue status
and execution prerequisites - Emergency pause state

The risk engine can return an approval decision, but should also return
reason codes and explanations. Policy values are set outside the AI
agent and cannot be changed by it during execution.

### Executor bot

Fetches quotes, requests simulations, submits approved transactions,
tracks status, and records outcomes. It does not blindly execute AI
output. The AI agent should not hold the private key or bypass risk
checks.

### Scheduler

Determines **when** a monitoring cycle runs; it does not decide what
trade to make. For an MVP, it can trigger the bot at a fixed interval.
Event-based triggers can be explored later.

## 6. End-to-end flow

``` text
Scheduler triggers a cycle
          ↓
Monitoring collects market state
          ↓
AI agent proposes an action
          ↓
Risk engine validates and recalculates costs
          ↓
     Approve or reject
       ↙         ↘
  Reject        Approve
  Record        Executor simulates and executes
  reason                    ↓
                    Record outcome and evaluate
```

Quotes and time-sensitive conditions must be refreshed immediately
before submission. An earlier approval can become stale and require
rejection or re-evaluation.

## 7. Example agent proposal

Illustrative format only; exact fields and units are undecided.

``` json
{
  "action": "ARBITRAGE",
  "assetId": "TOKENIZED_STOCK_ID",
  "buyVenue": "CHAIN_A_POOL",
  "sellVenue": "CHAIN_B_POOL",
  "amount": "100",
  "estimatedNetProfit": "0.50",
  "reason": "Quoted price difference appears to exceed estimated execution costs"
}
```

The risk engine independently verifies asset, venues, amount, quotes,
costs, and profitability. It must not treat the agent's estimate or
rationale as authoritative.

Example rejection:

``` json
{
  "approved": false,
  "reasonCode": "NET_PROFIT_BELOW_MINIMUM",
  "message": "Estimated profit after costs is below the configured threshold"
}
```

## 8. Guardrails and failure handling

Support at least these outcomes: - **Approved:** proposal passed
configured checks. - **Rejected:** one or more checks failed; no
transaction submitted. - **Stale:** quotes or data expired; refresh and
re-evaluate. - **Paused:** execution stopped due to an emergency pause
or critical dependency issue.

Reject or pause when net expected profit is too low, slippage or
exposure is too high, an asset/chain is not allowed, data is
stale/inconsistent, a required bridge/venue is unavailable, simulation
fails, or emergency stop is active.

Cross-chain state and bridge health should not be assumed to be fully
verifiable by a single pool hook. Any on-chain enforcement must be
limited to what the contract can actually verify.

## 9. Uniswap v4 and cross-chain considerations

The concept has discussed Uniswap v4 pools and hooks, but the exact role
of hooks, supported chains, bridge design, and transaction flow are
undecided.

-   A v4 hook may enforce certain rules in its pool/transaction context,
    depending on implementation.
-   A hook should not be assumed to know global cross-chain prices,
    bridge status, or total exposure across chains.
-   Cross-chain arbitrage is not automatically atomic. Design must
    account for execution order, settlement, bridge delays, inventory,
    and the possibility that one leg succeeds while another fails.
-   Arbitrage is not guaranteed profitable; estimates must include
    relevant costs and execution risk.

## 10. Revenue hypotheses

Possible models discussed: 1. Protocol fee on eligible swaps or
protocol-mediated execution. 2. Issuer/platform analytics, monitoring,
or integration services. 3. Later liquidity-management services.

No model is validated. Charging a share of realized arbitrage profit
requires a clear, enforceable way to attribute and settle that profit;
do not assume a pool hook can automatically observe net cross-chain bot
profit.

## 11. Hackathon MVP

A focused demo could include: - Two test chains or a controlled
simulation - One synthetic tokenized-stock asset - Two pools/venues with
intentionally different prices or depths - A simple scheduler-triggered
monitoring cycle - AI agent comparing arbitrage, rebalancing, and no
action - Deterministic risk engine with configurable policies - Executor
in simulation or testnet mode - Dashboard showing proposals,
approvals/rejections, reasons, costs, and outcomes

Demo sequence: 1. Show two markets with a price/depth discrepancy. 2.
Agent proposes a trade and explains its reasoning. 3. Risk engine
recalculates net outcome and approves or rejects. 4. Execute only if
approved. 5. Compare estimated and actual outcome. 6. Show a rejected
proposal, such as one failing minimum profit or slippage.

Suggested metrics: opportunities detected; approval/rejection counts and
reasons; estimated versus realized net outcome; demo execution
success/failure rate; detection-to-decision time; and change in price
discrepancy after execution.

Avoid claiming guaranteed profit or elimination of market inefficiency.

## 12. Differentiation and competitive framing

AI liquidity management, arbitrage bots, and cross-chain DeFi automation
already exist as broad categories. Do not claim that "AI arbitrage is
new."

Potential differentiation to investigate: - Specific focus on tokenized
stocks - Cross-chain market-inefficiency detection and capture -
Permissionless asset registration subject to eligibility criteria -
Auditable deterministic risk controls around agent-proposed actions -
Infrastructure for independent bot operators and LPs

These are hypotheses, not proof of uniqueness. A fuller
competitor/prior-art review remains necessary.

## 13. Open questions

1.  Which chains and venues will the MVP support?
2.  How is the same/equivalent tokenized stock identified across venues?
3.  Who verifies asset identity, issuer legitimacy, and market
    capitalization?
4.  How are minimum market-cap and liquidity-depth requirements
    measured?
5.  Does the MVP assume inventory on both chains, use a bridge, or
    simulate settlement?
6.  Who supplies capital and bears inventory or failed-leg risk?
7.  What is the exact execution architecture and role of Uniswap v4
    hooks?
8.  Who is the first paying customer: issuer/platform, LP, bot operator,
    or another party?
9.  How will revenue be charged and attributed?
10. What AI approach is justified by the data and demo scope?
11. How will AI be evaluated against a deterministic baseline?
12. What regulatory, issuer, custody, and market-structure constraints
    apply?

## 14. Guidance for further AI review

When reviewing or extending this concept: - Separate decisions from
hypotheses and unresolved questions. - Do not assume cross-chain
arbitrage is atomic, risk-free, or always profitable. - Do not assume a
Uniswap v4 hook can observe all cross-chain state. - Keep AI agent, risk
engine, executor bot, and scheduler as distinct roles. - Recommend a
testable hackathon MVP before production-scale architecture. - Identify
technical assumptions, trust assumptions, and failure modes. - Challenge
whether AI adds measurable value over a deterministic baseline. - Do not
invent partnerships, integrations, audits, traction, or competitor
findings.

------------------------------------------------------------------------

**One-line summary:** EquityMesh is proposed B2B infrastructure for
detecting and attempting to capture cross-chain market inefficiencies in
tokenized stocks, using an AI strategy agent to propose actions, a
deterministic risk engine to validate them, and an executor bot to
perform only approved actions.
