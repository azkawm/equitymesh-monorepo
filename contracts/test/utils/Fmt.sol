// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/// @notice String formatting helpers for readable test logs (thousand separators, fixed decimals, padding).
library Fmt {
    /// @dev 1234567890 with decimals=6, shown=2 -> "1,234.56" (truncates, does not round).
    function units(uint256 value, uint8 decimals, uint8 shown) internal pure returns (string memory) {
        uint256 base = 10 ** decimals;
        string memory whole = commas(value / base);
        if (shown == 0) return whole;
        uint256 frac = value % base;
        frac = shown <= decimals ? frac / 10 ** (decimals - shown) : frac * 10 ** (shown - decimals);
        return string.concat(whole, ".", zeroPad(frac, shown));
    }

    /// @dev Always prefixes a sign: "+1.50" / "-0.25".
    function signedUnits(int256 value, uint8 decimals, uint8 shown) internal pure returns (string memory) {
        if (value < 0) return string.concat("-", units(uint256(-value), decimals, shown));
        return string.concat("+", units(uint256(value), decimals, shown));
    }

    /// @dev Basis points -> signed percentage, e.g. 408 -> "+4.08%".
    function pct(int256 bps) internal pure returns (string memory) {
        return string.concat(signedUnits(bps, 2, 2), "%");
    }

    function commas(uint256 n) internal pure returns (string memory) {
        bytes memory digits = bytes(Strings.toString(n));
        uint256 len = digits.length;
        bytes memory out = new bytes(len + (len - 1) / 3);
        uint256 j = out.length;
        uint256 run;
        for (uint256 i = len; i > 0; i--) {
            if (run == 3) {
                out[--j] = ",";
                run = 0;
            }
            out[--j] = digits[i - 1];
            run++;
        }
        return string(out);
    }

    function zeroPad(uint256 n, uint256 width) internal pure returns (string memory s) {
        s = Strings.toString(n);
        while (bytes(s).length < width) {
            s = string.concat("0", s);
        }
    }

    function padRight(string memory s, uint256 width) internal pure returns (string memory) {
        uint256 len = bytes(s).length;
        if (len >= width) return s;
        return string.concat(s, _spaces(width - len));
    }

    function padLeft(string memory s, uint256 width) internal pure returns (string memory) {
        uint256 len = bytes(s).length;
        if (len >= width) return s;
        return string.concat(_spaces(width - len), s);
    }

    function _spaces(uint256 n) private pure returns (string memory) {
        bytes memory b = new bytes(n);
        for (uint256 i; i < n; i++) {
            b[i] = " ";
        }
        return string(b);
    }
}
