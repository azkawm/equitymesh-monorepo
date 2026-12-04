/** Token decimals shared by the contracts (script/utils/PriceMath.sol), bot, indexer and web. */
export const QUOTE_DECIMALS = 6; // mUSDT
export const STOCK_DECIMALS = 18; // mNVDA, mAAPL, ... (EVM chains)
export const PRICE_DECIMALS = 8; // oracle format: USD per token

export const QUOTE_UNIT = 10n ** BigInt(QUOTE_DECIMALS);
export const STOCK_UNIT = 10n ** BigInt(STOCK_DECIMALS);
