# EquityMesh indexer

Reads EquityMesh contract events from Base Sepolia, Unichain Sepolia and Sepolia with
`eth_getLogs` and writes them to the shared SQLite database (`packages/db`), next to the bot's
cycles. The dashboard's API (`dashboard/app/api`, see [docs/API.md](../docs/API.md)) serves them.
Read-only: it needs RPC URLs, never a private key.

```bash
npm run indexer:once   # catch up every chain to head - confirmations, then exit
npm run indexer        # keep following the chains (poll every INDEXER_POLL_SEC)
```

Settings: [.env.example](.env.example). Contract addresses and start blocks come from
`contracts/deployments/<chainId>.json`, so a redeploy or `AddStock` needs no indexer change.

## What it indexes

| Event | Contract | Table | Used for |
|---|---|---|---|
| `EquityMeshSwap` | hook | `pool_swaps` | every swap on our pools, the pool price after it (`sqrtPriceX96After`) |
| `SwapExecuted` | router | (joined into `pool_swaps`) | who traded: `bot`, `noise` or `other` (not through our router) |
| `Initialize` | PoolManager | `pool_inits` | each pool's starting price (first point of the price history) |
| `LiquidityModified` | router | `liquidity_events` | liquidity added / removed |
| `PoolRegistered`, `SwapLimitSet`, `PausedSet` | hook | `admin_events` | hook configuration history |
| `PriceUpdated(roundId, answer, updatedAt)` | MockOracle (stock, ETH) | `oracle_prices` (`mock-stock`, `mock-eth`) | on-chain reference prices |
| `PriceUpdated(assetId, price, observedAt, updatedAt, marketOpen)` | team PriceOracle | `oracle_prices` (`feed`) | once `PRICE_FEED_ORACLES` is set |

## How it reads

- **Streams.** One `eth_getLogs` filter ("stream") per start block: all contracts deployed together
  share one stream, a stock added later gets its own. Each stream has a cursor in `chain_cursors`.
- **Crash-safe and idempotent.** Each chunk's rows and the cursor move are written in one
  transaction; rows are keyed by `(chain_id, tx_hash, log_index)`, so re-reading a range adds nothing.
- **Reorg margin.** It stays `confirmations` blocks behind the head (10 on the L2s, 3 on Sepolia).
- **Range limits.** The block range per call halves when an RPC refuses it and grows back later.
- **History fallback.** If the RPC refuses old blocks (pruned node, free tier) it switches to the
  public RPC. For example, `unichain-sepolia.rpc.thyme.sh` keeps only 128 blocks without a key;
  `sepolia.unichain.org` has full history.
- **Pool creation.** Pool `Initialize` events are found with a separate stream that stops once
  every pool of the deployment is indexed.
- **Timestamps.** Block times come from the log when the RPC includes `blockTimestamp`, otherwise
  from `eth_getBlock` (cached).

Full backfill from the 2026-12-03 deploy took ~10 s on Base Sepolia (320k blocks), ~20 s on
Unichain Sepolia (1000-block calls) and ~2 s on Sepolia.
