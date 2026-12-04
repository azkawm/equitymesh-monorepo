import { parseAbi } from "viem";

/** Events of contracts/src/EquityMeshHook.sol. PoolId is bytes32. */
export const HOOK_EVENTS = parseAbi([
  "event EquityMeshSwap(bytes32 indexed poolId, address indexed sender, bytes32 indexed executorTag, int128 amount0, int128 amount1, uint160 sqrtPriceX96After, int24 tickAfter)",
  "event PoolRegistered(bytes32 indexed poolId, address currency0, address currency1, uint24 fee, int24 tickSpacing)",
  "event SwapLimitSet(bytes32 indexed poolId, uint128 maxAmount0, uint128 maxAmount1)",
  "event PausedSet(bool paused)",
]);

/** Events of contracts/src/EquityMeshRouter.sol. */
export const ROUTER_EVENTS = parseAbi([
  "event SwapExecuted(bytes32 indexed poolId, address indexed trader, bool zeroForOne, uint256 amountIn, uint256 amountOut)",
  "event LiquidityModified(bytes32 indexed poolId, int256 liquidityDelta, int128 amount0, int128 amount1)",
]);

/** Uniswap v4 PoolManager: pool creation with the starting price. */
export const POOL_MANAGER_EVENTS = parseAbi([
  "event Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)",
]);

/**
 * SaucerSwap V2 pool (Uniswap v3 core). Amounts are the POOL's deltas (positive = paid into the
 * pool), the opposite sign of the v4 hook's swapper-side deltas.
 */
export const V3_POOL_EVENTS = parseAbi([
  "event Initialize(uint160 sqrtPriceX96, int24 tick)",
  "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
  "event Mint(address sender, address indexed owner, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount, uint256 amount0, uint256 amount1)",
  "event Burn(address indexed owner, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount, uint256 amount0, uint256 amount1)",
]);

/** contracts/src/MockOracle.sol (stock / USD and ETH / USD, 8 decimals). */
export const MOCK_ORACLE_EVENTS = parseAbi(["event PriceUpdated(uint80 indexed roundId, int256 answer, uint256 updatedAt)"]);

/** The team price feed's PriceOracle (hafidabid/mock-oracle-multichain), USD with 8 decimals. */
export const FEED_ORACLE_EVENTS = parseAbi([
  "event PriceUpdated(bytes32 indexed assetId, uint256 price, uint64 observedAt, uint64 updatedAt, bool marketOpen)",
]);
