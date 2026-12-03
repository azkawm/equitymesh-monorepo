// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

/// @notice Token decimals and price conversions for the stock / quote token pools, e.g. mNVDA / mUSDT.
/// @dev priceE8 = quote currency (USD) per 1 stock token with 8 decimals (oracle format),
///      e.g. 180 USD = 180e8.
///      Raw pool ratio quoteRaw / stockRaw = priceE8 / SCALE, where
///      SCALE = 10^(STOCK_DECIMALS + PRICE_DECIMALS - QUOTE_DECIMALS) = 1e20 for 18 / 8 / 6.
///      QUOTE_DECIMALS follows USDT (6 decimals); MockUSDT must match it.
library PriceMath {
    uint8 internal constant STOCK_DECIMALS = 18;
    uint8 internal constant QUOTE_DECIMALS = 6;
    uint8 internal constant PRICE_DECIMALS = 8;

    /// @dev 1 whole quote token in raw units (1 USD = 1e6 raw).
    uint256 internal constant QUOTE_UNIT = 10 ** QUOTE_DECIMALS;
    /// @dev 1 whole stock token in raw units.
    uint256 internal constant STOCK_UNIT = 10 ** STOCK_DECIMALS;
    uint256 internal constant SCALE = 10 ** (STOCK_DECIMALS + PRICE_DECIMALS - QUOTE_DECIMALS);

    function sqrtPriceX96(uint256 priceE8_, bool stockIsCurrency0) internal pure returns (uint160) {
        uint256 ratioX192 = stockIsCurrency0
            ? Math.mulDiv(priceE8_, 1 << 192, SCALE)
            : Math.mulDiv(SCALE, 1 << 192, priceE8_);
        return uint160(Math.sqrt(ratioX192, Math.Rounding.Ceil));
    }

    function priceE8(uint160 sqrtP, bool stockIsCurrency0) internal pure returns (uint256) {
        if (stockIsCurrency0) return Math.mulDiv(Math.mulDiv(sqrtP, sqrtP, 1 << 96), SCALE, 1 << 96);
        return Math.mulDiv(Math.mulDiv(1 << 96, 1 << 96, sqrtP), SCALE, sqrtP);
    }

    /// @dev Quote raw value of `stockRaw` at `priceE8`.
    function stockToQuote(uint256 stockRaw, uint256 priceE8_) internal pure returns (uint256) {
        return Math.mulDiv(stockRaw, priceE8_, SCALE);
    }

    /// @dev Full-range liquidity for `quoteAmount` of depth at `priceE8`: L = sqrt(x * y).
    function fullRangeLiquidity(uint256 quoteAmount, uint256 priceE8_)
        internal
        pure
        returns (uint256 stockAmount, uint256 liquidity)
    {
        stockAmount = Math.mulDiv(quoteAmount, SCALE, priceE8_);
        liquidity = Math.sqrt(quoteAmount * stockAmount);
    }
}
