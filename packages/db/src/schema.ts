import type { Client } from "@libsql/client";

/**
 * Schema, versioned in `meta.schema_version`. Each migration runs once, in order, in one batch.
 * Never edit a shipped migration: append a new one.
 *
 * Units: times are unix milliseconds (`*_at`) unless named `*_sec`. Quote-token amounts (mUSDT,
 * 6 decimals) are INTEGER raw units so SQL can sum them. Stock amounts (18 decimals) and wei are
 * TEXT raw units (they overflow 64-bit integers). Prices are INTEGER with 8 decimals (`*_e8`).
 */
export const MIGRATIONS: string[][] = [
  // 1: bot cycles
  [
    `CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,

    // one row per bot cycle; `record` is the full cycles.jsonl line (BOT_SPEC section 2)
    `CREATE TABLE cycles (
      cycle_id        TEXT PRIMARY KEY,
      schema_version  INTEGER NOT NULL,
      started_at      INTEGER NOT NULL,
      finished_at     INTEGER NOT NULL,
      mode            TEXT NOT NULL,
      strategy        TEXT NOT NULL,
      outcome         TEXT NOT NULL,
      reason_code     TEXT,
      ticker          TEXT,
      session_state   TEXT,
      session_reason  TEXT,
      gap_bps         INTEGER,
      proposal_action TEXT,
      approved        INTEGER,
      buy_chain_id    INTEGER,
      sell_chain_id   INTEGER,
      quote_in        INTEGER,
      expected_gross  INTEGER,
      est_net         INTEGER,
      actual_net      INTEGER,
      gap_after_bps   INTEGER,
      monitor_ms      INTEGER,
      strategy_ms     INTEGER,
      risk_ms         INTEGER,
      execution_ms    INTEGER,
      breaker_open    INTEGER NOT NULL,
      error_count     INTEGER NOT NULL,
      record          TEXT NOT NULL
    )`,
    `CREATE INDEX cycles_time ON cycles (started_at DESC)`,
    `CREATE INDEX cycles_ticker_time ON cycles (ticker, started_at DESC)`,
    `CREATE INDEX cycles_outcome_time ON cycles (outcome, started_at DESC)`,

    // one row per stock per cycle (every stock is evaluated, at most one trades)
    `CREATE TABLE market_evals (
      cycle_id     TEXT NOT NULL REFERENCES cycles (cycle_id),
      ticker       TEXT NOT NULL,
      started_at   INTEGER NOT NULL,
      stock_symbol TEXT NOT NULL,
      gap_bps      INTEGER,
      status       TEXT,
      reason_code  TEXT,
      price_error  TEXT,
      PRIMARY KEY (cycle_id, ticker)
    )`,
    `CREATE INDEX market_evals_ticker_time ON market_evals (ticker, started_at DESC)`,

    // one row per sent (or simulated) swap leg
    `CREATE TABLE legs (
      cycle_id                TEXT NOT NULL REFERENCES cycles (cycle_id),
      side                    TEXT NOT NULL,
      attempt                 INTEGER NOT NULL,
      started_at              INTEGER NOT NULL,
      ticker                  TEXT,
      chain_id                INTEGER NOT NULL,
      status                  TEXT NOT NULL,
      tx_hash                 TEXT,
      amount_in               TEXT NOT NULL,
      min_amount_out          TEXT NOT NULL,
      amount_out              TEXT,
      quoted_amount_out       TEXT NOT NULL,
      gas_used                INTEGER,
      effective_gas_price_wei TEXT,
      l1_fee_wei              TEXT,
      block_number            INTEGER,
      revert_reason           TEXT,
      PRIMARY KEY (cycle_id, side, attempt)
    )`,
    `CREATE INDEX legs_tx ON legs (tx_hash)`,

    // bot balances per chain, before the cycle and (after a trade) after it
    `CREATE TABLE inventory (
      cycle_id   TEXT NOT NULL REFERENCES cycles (cycle_id),
      phase      TEXT NOT NULL CHECK (phase IN ('before', 'after')),
      chain_id   INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      quote      INTEGER NOT NULL,
      eth_wei    TEXT NOT NULL,
      stocks     TEXT NOT NULL,
      PRIMARY KEY (cycle_id, phase, chain_id)
    )`,
    `CREATE INDEX inventory_time ON inventory (started_at DESC)`,

    // reference price per stock, one row per distinct observation (price API or MockOracle)
    `CREATE TABLE reference_prices (
      ticker          TEXT NOT NULL,
      observed_at_sec INTEGER NOT NULL,
      price_e8        INTEGER NOT NULL,
      source          TEXT NOT NULL,
      provider        TEXT,
      first_seen_at   INTEGER NOT NULL,
      PRIMARY KEY (ticker, observed_at_sec)
    )`,

    // latest live view per stock (venue prices, hook state, balances), overwritten each cycle
    `CREATE TABLE market_latest (
      ticker     TEXT PRIMARY KEY,
      updated_at INTEGER NOT NULL,
      cycle_id   TEXT NOT NULL,
      view       TEXT NOT NULL
    )`,
  ],

  // 2: indexer (chain events read with eth_getLogs). Every event row is keyed by
  // (chain_id, tx_hash, log_index), so re-reading a block range never duplicates anything.
  [
    // next block to read per chain and stream (a stream = one getLogs filter)
    `CREATE TABLE chain_cursors (
      chain_id   INTEGER NOT NULL,
      stream     TEXT NOT NULL,
      next_block INTEGER NOT NULL,
      head_block INTEGER,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (chain_id, stream)
    )`,

    // every swap on our pools (hook EquityMeshSwap), joined with the router's SwapExecuted for the trader
    `CREATE TABLE pool_swaps (
      chain_id       INTEGER NOT NULL,
      tx_hash        TEXT NOT NULL,
      log_index      INTEGER NOT NULL,
      block_number   INTEGER NOT NULL,
      block_time     INTEGER NOT NULL,
      pool_id        TEXT NOT NULL,
      ticker         TEXT NOT NULL,
      sender         TEXT NOT NULL,
      executor_tag   TEXT NOT NULL,
      amount0        TEXT NOT NULL,
      amount1        TEXT NOT NULL,
      sqrt_price_x96 TEXT NOT NULL,
      tick           INTEGER NOT NULL,
      price_e8       INTEGER NOT NULL,
      trader         TEXT,
      trader_label   TEXT NOT NULL,
      side           TEXT NOT NULL CHECK (side IN ('BUY', 'SELL')),
      quote_amount   INTEGER NOT NULL,
      stock_amount   TEXT NOT NULL,
      PRIMARY KEY (chain_id, tx_hash, log_index)
    )`,
    `CREATE INDEX pool_swaps_ticker_time ON pool_swaps (ticker, block_time)`,
    `CREATE INDEX pool_swaps_time ON pool_swaps (block_time DESC)`,

    // pool creation (PoolManager Initialize): the first point of each pool's price history
    `CREATE TABLE pool_inits (
      chain_id       INTEGER NOT NULL,
      pool_id        TEXT NOT NULL,
      ticker         TEXT NOT NULL,
      tx_hash        TEXT NOT NULL,
      log_index      INTEGER NOT NULL,
      block_number   INTEGER NOT NULL,
      block_time     INTEGER NOT NULL,
      sqrt_price_x96 TEXT NOT NULL,
      tick           INTEGER NOT NULL,
      price_e8       INTEGER NOT NULL,
      PRIMARY KEY (chain_id, pool_id)
    )`,

    // router LiquidityModified (liquidity added / removed through our router)
    `CREATE TABLE liquidity_events (
      chain_id        INTEGER NOT NULL,
      tx_hash         TEXT NOT NULL,
      log_index       INTEGER NOT NULL,
      block_number    INTEGER NOT NULL,
      block_time      INTEGER NOT NULL,
      pool_id         TEXT NOT NULL,
      ticker          TEXT,
      liquidity_delta TEXT NOT NULL,
      amount0         TEXT NOT NULL,
      amount1         TEXT NOT NULL,
      PRIMARY KEY (chain_id, tx_hash, log_index)
    )`,

    // hook configuration history (PoolRegistered, SwapLimitSet, PausedSet)
    `CREATE TABLE admin_events (
      chain_id     INTEGER NOT NULL,
      tx_hash      TEXT NOT NULL,
      log_index    INTEGER NOT NULL,
      block_number INTEGER NOT NULL,
      block_time   INTEGER NOT NULL,
      contract     TEXT NOT NULL,
      event        TEXT NOT NULL,
      pool_id      TEXT,
      ticker       TEXT,
      data         TEXT NOT NULL,
      PRIMARY KEY (chain_id, tx_hash, log_index)
    )`,

    // on-chain oracle updates: our MockOracles (stock, ETH) and the team price feed's PriceOracle
    `CREATE TABLE oracle_prices (
      chain_id        INTEGER NOT NULL,
      tx_hash         TEXT NOT NULL,
      log_index       INTEGER NOT NULL,
      block_number    INTEGER NOT NULL,
      block_time      INTEGER NOT NULL,
      oracle          TEXT NOT NULL,
      kind            TEXT NOT NULL CHECK (kind IN ('mock-stock', 'mock-eth', 'feed')),
      ticker          TEXT NOT NULL,
      price_e8        INTEGER NOT NULL,
      observed_at_sec INTEGER,
      market_open     INTEGER,
      PRIMARY KEY (chain_id, tx_hash, log_index)
    )`,
    `CREATE INDEX oracle_prices_ticker_time ON oracle_prices (ticker, block_time)`,
  ],
];

export const SCHEMA_VERSION = MIGRATIONS.length;

export async function schemaVersion(db: Client): Promise<number> {
  const t = await db.execute(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'`);
  if (t.rows.length === 0) return 0;
  const r = await db.execute(`SELECT value FROM meta WHERE key = 'schema_version'`);
  return r.rows.length === 0 ? 0 : Number(r.rows[0]!.value);
}

/** Applies pending migrations. Refuses a database newer than this code. */
export async function migrate(db: Client): Promise<void> {
  const current = await schemaVersion(db);
  if (current > SCHEMA_VERSION) {
    throw new Error(`database schema v${current} is newer than this code (v${SCHEMA_VERSION}); update the code`);
  }
  for (let v = current; v < SCHEMA_VERSION; v++) {
    try {
      await db.batch(
        [
          ...MIGRATIONS[v]!,
          { sql: `INSERT INTO meta (key, value) VALUES ('schema_version', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, args: [String(v + 1)] },
        ],
        "write",
      );
    } catch (err) {
      // the bot and the indexer may start together: if the other one applied it, carry on
      if ((await schemaVersion(db)) > v) continue;
      throw err;
    }
  }
}
