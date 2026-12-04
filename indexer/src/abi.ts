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

/** contracts/src/MockOracle.sol (stock / USD and ETH / USD, 8 decimals). */
export const MOCK_ORACLE_EVENTS = parseAbi(["event PriceUpdated(uint80 indexed roundId, int256 answer, uint256 updatedAt)"]);

/** The team price feed's PriceOracle (hafidabid/mock-oracle-multichain), USD with 8 decimals. */
export const FEED_ORACLE_EVENTS = parseAbi([
  "event PriceUpdated(bytes32 indexed assetId, uint256 price, uint64 observedAt, uint64 updatedAt, bool marketOpen)",
]);
