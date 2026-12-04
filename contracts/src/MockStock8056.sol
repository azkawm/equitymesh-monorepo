// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {
    IScaledUIAmount,
    IScaledUIAmountNewUIMultiplier,
    IScaledUIAmountConversion,
    IScaledUIAmountBalances
} from "./interfaces/IScaledUIAmount.sol";
import {ScaledUIMultiplier} from "./ScaledUIMultiplier.sol";

/// @title MockStock8056
/// @notice Testnet-only synthetic tokenized stock implementing ERC-8056 (Scaled UI Amount).
///         Non-upgradeable. Only the owner can mint and schedule multiplier changes.
/// @dev Raw balances never change because of the multiplier; Uniswap pools and the bot
///      operate on raw amounts. The multiplier models corporate actions such as stock splits
///      (e.g. a 2-for-1 split = multiplier 2e18) for display purposes only. The multiplier
///      logic lives in ScaledUIMultiplier (shared with the Hedera companion, StockUIMultiplier).
contract MockStock8056 is ERC20, ERC165, Ownable, ScaledUIMultiplier, IScaledUIAmountBalances {
    constructor(string memory name_, string memory symbol_, address initialOwner)
        ERC20(name_, symbol_)
        Ownable(initialOwner)
    {}

    // ---------------------------------------------------------------------
    // Supply
    // ---------------------------------------------------------------------

    function mint(address to, uint256 amount) external onlyOwner {
        _mint(to, amount);
    }

    // ---------------------------------------------------------------------
    // ERC-8056 multiplier management
    // ---------------------------------------------------------------------

    /// @notice Schedule a new UI multiplier. Supersedes any update that has not yet taken effect.
    function setUIMultiplier(uint256 newMultiplier, uint256 effectiveAtTimestamp) external onlyOwner {
        _scheduleUIMultiplier(newMultiplier, effectiveAtTimestamp);
    }

    /// @notice Cancel a scheduled multiplier update that has not yet taken effect.
    function cancelUIMultiplierUpdate() external onlyOwner {
        _cancelUIMultiplierUpdate();
    }

    // ---------------------------------------------------------------------
    // ERC-8056 UI balances (optional extension)
    // ---------------------------------------------------------------------

    /// @inheritdoc IScaledUIAmountBalances
    function balanceOfUI(address account) external view returns (uint256) {
        return toUIAmount(balanceOf(account));
    }

    /// @inheritdoc IScaledUIAmountBalances
    function totalSupplyUI() external view returns (uint256) {
        return toUIAmount(totalSupply());
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    /// @dev Emits the optional TransferWithUIAmount event alongside the standard Transfer event.
    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        emit TransferWithUIAmount(from, to, value, toUIAmount(value));
    }

    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == type(IScaledUIAmount).interfaceId
            || interfaceId == type(IScaledUIAmountNewUIMultiplier).interfaceId
            || interfaceId == type(IScaledUIAmountConversion).interfaceId
            || interfaceId == type(IScaledUIAmountBalances).interfaceId || super.supportsInterface(interfaceId);
    }
}
