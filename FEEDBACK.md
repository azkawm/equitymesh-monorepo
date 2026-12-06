# Uniswap v4 developer feedback: EquityMesh

EquityMesh runs Uniswap v4 pools for tokenized stocks (mAAPL, mMSFT, mNVDA, mZM / mUSDT) on Base Sepolia, Unichain
Sepolia and Ethereum Sepolia, with our own hook and router on the `PoolManager`, and the v4 periphery `StateView` and
`V4Quoter` for reads. An arbitrage bot trades between those pools (and a SaucerSwap V2 pool on Hedera) every 15
seconds. Where the code lives: [README → Uniswap v4 integration](README.md#uniswap-v4-integration-where-to-look).

## What worked well

- **Hooks fit an issuer's controls.** We needed exactly three callbacks: `beforeInitialize` (only the issuer can create
  pools that use the hook, an asset allowlist), `beforeSwap` (an emergency pause that never traps liquidity) and
  `afterSwap` (a per-pool maximum swap size). Everything else stays off, and the hook stays small and non-upgradeable.
- **`afterSwap` sees the real amounts.** Checking the limit on the `BalanceDelta` that was actually swapped, rather
  than on the requested amount, made the size cap exact no matter how the swap was specified or routed.
- **`hookData` for attribution.** Passing a 32-byte tag through `hookData` and emitting it in our own
  `EquityMeshSwap` event let the indexer attribute every swap to the bot, the noise trader or anyone else.
- **One `PoolManager` per chain.** All four stock pools on a chain share one hook and one router, which kept
  deployment and monitoring simple across three chains.
- **`StateView`.** Reading `getSlot0` and `getLiquidity` by pool id gave the bot cheap, consistent pool state on every
  chain.

## What was harder than expected

- **Real price to `sqrtPriceX96` to tick.** The most time went into the conversion chain between a real price (USD
  per stock, from our oracle), `sqrtPriceX96` and the tick, with tokens of different decimals (stocks 18, mUSDT 6)
  and a stock that can be either `currency0` or `currency1`. Nothing in the v4 docs shows that correlation end to end
  with a worked example, so we wrote our own helpers (`PriceMath.sqrtPriceX96` and `PriceMath.priceE8` in
  [`contracts/script/utils/PriceMath.sol`](contracts/script/utils/PriceMath.sol)) and checked them against the
  pools' prices.
- **Sizing liquidity as `uint128`.** `modifyLiquidity` takes a liquidity amount, not token amounts, so seeding a pool
  with a given depth in USD meant computing the `uint128` liquidity ourselves (`PriceMath.fullRangeLiquidity`). A
  calculator from token amounts and a price range to liquidity, and back, would have saved a lot of trial and error.
- **Hook address flags.** The hook's permissions must be encoded in its address, so deploying meant mining a CREATE2
  salt (our `HookMiner`). It works, but it is the first thing that surprises a new hook author, and a mismatch only
  shows up as a revert at deploy time. A clearer error naming the expected flags would help.
- **The unlock / settle / take flow.** Writing our own router meant getting `unlock`, the callback, `settle` (with
  `sync` before paying) and `take` exactly right, including the sign conventions of `BalanceDelta`. A minimal,
  audited "single swap router" example in the docs would save every team this step.
- **Positions are recorded under the caller.** v4 records liquidity positions under the contract that calls
  `modifyLiquidity`, so our router had to make liquidity owner-only; otherwise anyone could have removed it. This is
  easy to miss when the router also serves public swaps.
- **`V4Quoter` is not a view function.** It simulates the swap and reverts internally, so it has to be called with
  `eth_call` / `simulateContract`, not as a normal read. Our bot calls it every cycle; the docs could say this more
  prominently.
- **Testnet deployments.** Finding the right `PoolManager`, `StateView` and `V4Quoter` addresses per testnet took
  time; one table of official testnet addresses would help.

## Suggestions

1. A worked example, with a small calculator, for real price → `sqrtPriceX96` → tick and back, including tokens with
   different decimals and either token order.
2. A liquidity calculator: token amounts and a price range in, `uint128` liquidity out (and the reverse), for use
   before calling `modifyLiquidity`.
3. A copy-paste minimal swap router (exact-in, single pool, `minAmountOut` and deadline) in the v4 docs.
4. Hook-flag validation errors that name the missing or extra permission bits.
5. A note on position ownership for routers that call `modifyLiquidity`.
6. A single page of periphery addresses (`StateView`, `V4Quoter`, `PositionManager`) for each supported testnet.

## Links

- Hook: [`contracts/src/EquityMeshHook.sol`](contracts/src/EquityMeshHook.sol) · Router:
  [`contracts/src/EquityMeshRouter.sol`](contracts/src/EquityMeshRouter.sol)
- Live dashboard: https://app-equitymesh.projectdeadwood.my.id · API: https://api-equitymesh.projectdeadwood.my.id
