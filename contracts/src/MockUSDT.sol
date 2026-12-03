// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title MockUSDT
/// @notice Testnet-only US dollar stablecoin used as the quote asset in EquityMesh pools.
///         Non-upgradeable. Only the owner can mint. Not affiliated with Tether.
/// @dev 6 decimals, like USDT. Scripts and tests refer to it as the "quote" token;
///      script/utils/PriceMath.sol QUOTE_DECIMALS must match.
contract MockUSDT is ERC20, Ownable {
    constructor(address initialOwner) ERC20("Mock USDT", "mUSDT") Ownable(initialOwner) {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }
}
