// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Parses human decimal strings from env vars, e.g. decimal("102.5", 8) = 10250000000.
library Parse {
    function decimal(string memory s, uint8 decimals) internal pure returns (uint256 value) {
        bytes memory b = bytes(s);
        require(b.length > 0, "Parse: empty number");
        bool seenDot;
        uint256 fracDigits;
        for (uint256 i; i < b.length; i++) {
            bytes1 ch = b[i];
            if (ch == ".") {
                require(!seenDot, "Parse: invalid number");
                seenDot = true;
                continue;
            }
            require(ch >= "0" && ch <= "9", "Parse: invalid number");
            if (seenDot) {
                fracDigits++;
                require(fracDigits <= decimals, "Parse: too many decimals");
            }
            value = value * 10 + (uint8(ch) - 48);
        }
        value *= 10 ** (decimals - fracDigits);
    }
}
