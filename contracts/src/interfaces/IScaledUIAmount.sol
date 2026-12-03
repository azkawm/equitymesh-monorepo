// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ERC-8056: Scaled UI Amount Extension for ERC-20 Tokens (Draft)
/// @notice The UI multiplier only changes how balances are *displayed*. All standard ERC-20
///         functions (balanceOf, transfer, transferFrom, ...) keep operating on raw amounts.
/// @dev Multiplier uses 18 decimals (1e18 = 1.0). See https://eips.ethereum.org/EIPS/eip-8056

/// @dev ERC-165 interface ID: 0xa60bf13d (REQUIRED)
interface IScaledUIAmount {
    event UIMultiplierUpdated(uint256 oldMultiplier, uint256 newMultiplier, uint256 effectiveAtTimestamp);

    /// @dev OPTIONAL event in the spec.
    event TransferWithUIAmount(address indexed from, address indexed to, uint256 amount, uint256 uiAmount);

    /// @dev OPTIONAL event in the spec; SHOULD be emitted when a scheduled update is cancelled or superseded.
    event UIMultiplierUpdateCancelled(uint256 cancelledMultiplier, uint256 cancelledEffectiveAt);

    /// @notice Current effective UI multiplier (18 decimals, 1e18 = 1.0).
    function uiMultiplier() external view returns (uint256);
}

/// @dev ERC-165 interface ID: 0x4bd27648 (REQUIRED)
interface IScaledUIAmountNewUIMultiplier {
    /// @notice Pending UI multiplier scheduled to take effect at `effectiveAt()`.
    function newUIMultiplier() external view returns (uint256);

    /// @notice Timestamp at which the pending multiplier becomes effective.
    function effectiveAt() external view returns (uint256);
}

/// @dev ERC-165 interface ID: 0x57854fc3 (OPTIONAL)
interface IScaledUIAmountConversion {
    function toUIAmount(uint256 rawAmount) external view returns (uint256);
    function fromUIAmount(uint256 uiAmount) external view returns (uint256);
}

/// @dev ERC-165 interface ID: 0xd890fd71 (OPTIONAL)
interface IScaledUIAmountBalances {
    function balanceOfUI(address account) external view returns (uint256);
    function totalSupplyUI() external view returns (uint256);
}
