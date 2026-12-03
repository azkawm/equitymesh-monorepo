import { parseAbi } from "viem";

/**
 * Minimal hand-written ABIs: only what the bot calls or decodes.
 * Source of truth: contracts/src/*.sol and Uniswap v4-periphery (StateView, V4Quoter).
 */

const POOL_KEY = "struct PoolKey { address currency0; address currency1; uint24 fee; int24 tickSpacing; address hooks; }";

export const stateViewAbi = parseAbi([
  "function getSlot0(bytes32 poolId) view returns (uint160 sqrtPriceX96, int24 tick, uint24 protocolFee, uint24 lpFee)",
  "function getLiquidity(bytes32 poolId) view returns (uint128 liquidity)",
]);

/** V4Quoter: not a view function (it simulates and reverts internally), so call it via simulateContract / eth_call. */
export const quoterAbi = parseAbi([
  POOL_KEY,
  "struct QuoteExactSingleParams { PoolKey poolKey; bool zeroForOne; uint128 exactAmount; bytes hookData; }",
  "function quoteExactInputSingle(QuoteExactSingleParams params) returns (uint256 amountOut, uint256 gasEstimate)",
]);

export const routerAbi = parseAbi([
  POOL_KEY,
  "function swapExactInputSingle(PoolKey key, bool zeroForOne, uint256 amountIn, uint256 minAmountOut, uint256 deadline, bytes hookData) returns (uint256 amountOut)",
  "function owner() view returns (address)",
  "event SwapExecuted(bytes32 indexed poolId, address indexed trader, bool zeroForOne, uint256 amountIn, uint256 amountOut)",
  "error NotPoolManager()",
  "error DeadlineExpired(uint256 deadline)",
  "error InsufficientOutput(uint256 amountOut, uint256 minAmountOut)",
  "error InvalidAmount()",
  "error NativeCurrencyNotSupported()",
  "error UnexpectedSwapDelta()",
  // PoolManager wraps hook reverts in this error; decoded to find SwapsPaused / SwapExceedsLimit.
  "error WrappedError(address target, bytes4 selector, bytes reason, bytes details)",
]);

export const hookAbi = parseAbi([
  "function paused() view returns (bool)",
  "function swapLimits(bytes32 poolId) view returns (uint128 maxAmount0, uint128 maxAmount1)",
  "function owner() view returns (address)",
  "event EquityMeshSwap(bytes32 indexed poolId, address indexed sender, bytes32 indexed executorTag, int128 amount0, int128 amount1, uint160 sqrtPriceX96After, int24 tickAfter)",
  "error SwapsPaused()",
  "error SwapExceedsLimit(uint256 amount0, uint256 amount1, uint128 maxAmount0, uint128 maxAmount1)",
]);

export const oracleAbi = parseAbi([
  "function decimals() view returns (uint8)",
  "function latestRoundData() view returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)",
]);

/** ERC-8056 reads on MockStock8056. */
export const scaledUiAbi = parseAbi([
  "function uiMultiplier() view returns (uint256)",
  "function newUIMultiplier() view returns (uint256)",
  "function effectiveAt() view returns (uint256)",
]);

export { erc20Abi } from "viem";
