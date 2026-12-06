# EquityMesh on Hedera testnet (SaucerSwap V2)

Hedera is EquityMesh's fourth venue. There is no Uniswap v4 on Hedera, so the stock trades in a
**SaucerSwap V2** pool (a Uniswap v3 fork) instead of behind our hook:

| piece | Hedera | EVM testnets |
| --- | --- | --- |
| quote token | HTS `mUSDT`, 6 decimals | ERC-20 `mUSDT`, 6 decimals |
| stock token | HTS `mNVDA`, **8 decimals** | `MockStock8056`, 18 decimals |
| ERC-8056 UI multiplier | `StockUIMultiplier` companion contract (HTS tokens cannot carry it) | built into `MockStock8056` |
| pool | SaucerSwap V2, 0.30% fee tier, full range | Uniswap v4 + `EquityMeshHook` |
| pause / per-swap limits | `venueLimits` in `deployments/296.json` (enforced by the bot) | the hook |
| oracles | `MockOracle` NVDA/USD + HBAR/USD (gas costs) | `MockOracle` stock/USD + ETH/USD |

The bot keeps 18-decimal stock units internally on every venue; the SaucerSwap venue
(`bot/src/chain/saucer.ts`) converts at its boundary. The indexer stores `stockAmount` in 18
decimals too, so dashboards treat all chains alike.

## Deploy

This folder is a standalone package (not a root workspace): the Hedera SDK it needs has open
`npm audit` advisories (protobufjs / grpc-js / elliptic, via `@hashgraph/sdk`), so it is installed
only on the machine that runs the deploy and never ships with the bot, indexer or dashboard.

```bash
cd contracts && forge build && cd ..          # the script deploys the forge artifacts
cd hedera && npm install
npm run plan                                  # read-only: accounts, fees, steps, HBAR budget
npm run deploy -- --only accounts             # then one step at a time (or `npm run deploy` for all)
npm run smoke                                 # read-only pool check; `npm run smoke -- --broadcast` = $100 test buy
```

Keys come from `contracts/.env` (`DEPLOYER_PRIVATE_KEY`, `BOT_PRIVATE_KEY`, `NOISE_TRADER_PRIVATE_KEY`,
the same wallets as on the EVM chains). Optional: `HEDERA_TESTNET_RPC_URL` (default Hashio),
`HEDERA_MIRROR_URL`, `HEDERA_BOT_HBAR` (40), `HEDERA_NOISE_HBAR` (20). The start price defaults to
the Base Sepolia NVDA MockOracle; override with `--price 181.25`.

### Before the first broadcast

The deployer's EVM address (printed by `npm run plan`) must exist on Hedera testnet with enough
HBAR. Send HBAR to that EVM address from the faucet / a Hedera portal account: this creates a
"hollow" account that the first transaction completes. The bot and noise-trader accounts are created
by the `accounts` step (EVM alias = their address, unlimited auto-associations).

### Steps (resumable)

Progress is kept in `hedera/state/296.json` (git-ignored); every step also checks the chain or the
mirror node first, so re-running skips finished work.

| step | what | sent via |
| --- | --- | --- |
| `accounts` | create bot + noise accounts, top up HBAR | SDK |
| `tokens` | create HTS mUSDT + mNVDA (treasury, admin and supply key = deployer) | SDK |
| `associate` | bot / noise with both tokens; deployer with the SaucerSwap LP NFT (0.0.1310436) | SDK |
| `oracles` | NVDA/USD + HBAR/USD `MockOracle` | relay (EVM) |
| `companion` | `StockUIMultiplier(mNVDA, deployer)` | relay |
| `distribute` | $100k mUSDT + $100k mNVDA to the bot and the noise trader | SDK |
| `allowances` | deployer -> position manager; bot / noise -> SwapRouter (both tokens) | SDK |
| `pool` | position manager `multicall[createAndInitializePoolIfNecessary, refundETH]` + pool creation fee | relay |
| `liquidity` | position manager `multicall[mint, refundETH]` + mint fee, full range, $500k per side | relay |
| `write` | `contracts/deployments/296.json`, validated with the loader the bot uses | file |

Once `296.json` exists, the bot adds Hedera to the NVDA market automatically (still `DRY_RUN` until
you say otherwise) and the indexer starts indexing it.

### Budget (plan output, 2026-12-05: 1 HBAR = $0.0475, gas 188 tinybar)

About **350 HBAR** upper bound (~$17): SaucerSwap pool creation fee $10 (**~210 HBAR**, plus 5%
buffer refunded), 2 HTS token creations ($1 each, ~42 HBAR), 60 HBAR moved to the bot / noise
wallets for their own gas, contract deploys and the rest a few HBAR each. Hedera charges at least
80% of a transaction's gas limit, so limits are estimate +30%.

### What the first real deploy taught us (2026-12-06)

- **Minting the position cannot be simulated.** The relay answers `INVALID_NFT_ID` to both `eth_estimateGas` and
  `eth_call` for `mint`: the call mints the LP NFT and transfers it, and the simulator does not know the new serial.
  The real transaction succeeds (783,932 gas). The `liquidity` step therefore sends with a fixed 2,000,000 gas limit
  when the simulation fails with exactly that error.
- **SaucerSwap's QuoterV2 cannot quote our tokens**: `TOKEN_NOT_ASSOCIATED_TO_ACCOUNT`. The quoter receives the
  output for an instant and has no association (and no automatic associations) for unlisted tokens. `npm run smoke`
  and the bot quote by simulating the router swap from an associated trader instead.
- Actual cost: about 325 HBAR (pool creation fee ~215). Run the steps one at a time: `write` does not depend on
  `liquidity` having succeeded, so do not loop over them blindly.

## SaucerSwap testnet contracts

Factory 0.0.1197038, SwapRouter 0.0.1414040, QuoterV2 0.0.1390002, NonfungiblePositionManager
0.0.1308184, LP NFT 0.0.1310436 (docs.saucerswap.finance/developers/contracts). Fees are read from
the factory (`poolCreateFee()`, `mintFee()`, in tinycents) and converted with the mirror node's
exchange rate.
