// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {
    IScaledUIAmount,
    IScaledUIAmountNewUIMultiplier,
    IScaledUIAmountConversion,
    IScaledUIAmountBalances
} from "./interfaces/IScaledUIAmount.sol";

/// @title MockStock8056
/// @notice Testnet-only synthetic tokenized stock implementing ERC-8056 (Scaled UI Amount).
///         Non-upgradeable. Only the owner can mint and schedule multiplier changes.
/// @dev Raw balances never change because of the multiplier; Uniswap pools and the bot
///      operate on raw amounts. The multiplier models corporate actions such as stock splits
///      (e.g. a 2-for-1 split = multiplier 2e18) for display purposes only.
contract MockStock8056 is
    ERC20,
    ERC165,
    Ownable,
    IScaledUIAmount,
    IScaledUIAmountNewUIMultiplier,
    IScaledUIAmountConversion,
    IScaledUIAmountBalances
{
    uint256 public constant MULTIPLIER_DECIMALS = 1e18;

    /// @dev Multiplier in force until `_effectiveAt`.
    uint256 private _uiMultiplier;
    /// @dev Multiplier in force from `_effectiveAt` on. Equals `_uiMultiplier` when nothing is pending.
    uint256 private _newUIMultiplier;
    /// @dev 0 when no update has ever been scheduled or the last one was cancelled.
    uint256 private _effectiveAt;

    error InvalidMultiplier();
    error EffectiveAtNotInFuture();
    error NoPendingUpdate();

    constructor(string memory name_, string memory symbol_, address initialOwner)
        ERC20(name_, symbol_)
        Ownable(initialOwner)
    {
        _uiMultiplier = MULTIPLIER_DECIMALS;
        _newUIMultiplier = MULTIPLIER_DECIMALS;
    }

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
        if (newMultiplier == 0) revert InvalidMultiplier();
        if (effectiveAtTimestamp <= block.timestamp) revert EffectiveAtNotInFuture();

        if (block.timestamp >= _effectiveAt) {
            // Previous schedule (if any) already took effect: promote it to current.
            _uiMultiplier = _newUIMultiplier;
        } else {
            // Previous schedule is still pending: it is superseded.
            emit UIMultiplierUpdateCancelled(_newUIMultiplier, _effectiveAt);
        }

        _newUIMultiplier = newMultiplier;
        _effectiveAt = effectiveAtTimestamp;

        emit UIMultiplierUpdated(_uiMultiplier, newMultiplier, effectiveAtTimestamp);
    }

    /// @notice Cancel a scheduled multiplier update that has not yet taken effect.
    function cancelUIMultiplierUpdate() external onlyOwner {
        if (block.timestamp >= _effectiveAt) revert NoPendingUpdate();

        emit UIMultiplierUpdateCancelled(_newUIMultiplier, _effectiveAt);

        _newUIMultiplier = _uiMultiplier;
        _effectiveAt = 0;
    }

    /// @inheritdoc IScaledUIAmount
    function uiMultiplier() public view returns (uint256) {
        return block.timestamp >= _effectiveAt ? _newUIMultiplier : _uiMultiplier;
    }

    /// @inheritdoc IScaledUIAmountNewUIMultiplier
    function newUIMultiplier() external view returns (uint256) {
        return _newUIMultiplier;
    }

    /// @inheritdoc IScaledUIAmountNewUIMultiplier
    function effectiveAt() external view returns (uint256) {
        return _effectiveAt;
    }

    // ---------------------------------------------------------------------
    // ERC-8056 conversion + UI balances (optional extensions)
    // ---------------------------------------------------------------------

    /// @inheritdoc IScaledUIAmountConversion
    function toUIAmount(uint256 rawAmount) public view returns (uint256) {
        return Math.mulDiv(rawAmount, uiMultiplier(), MULTIPLIER_DECIMALS);
    }

    /// @inheritdoc IScaledUIAmountConversion
    function fromUIAmount(uint256 uiAmount) public view returns (uint256) {
        return Math.mulDiv(uiAmount, MULTIPLIER_DECIMALS, uiMultiplier());
    }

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
