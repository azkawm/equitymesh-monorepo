// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {
    IScaledUIAmount,
    IScaledUIAmountNewUIMultiplier,
    IScaledUIAmountConversion
} from "./interfaces/IScaledUIAmount.sol";

/// @title ScaledUIMultiplier
/// @notice ERC-8056 (Scaled UI Amount) multiplier logic shared by MockStock8056 (an ERC-20 with the
///         extension built in) and StockUIMultiplier (a companion for tokens that cannot carry it,
///         e.g. Hedera HTS tokens). Access control is left to the inheriting contract.
/// @dev The multiplier is display-only: raw balances never change, pools and the bot use raw amounts.
abstract contract ScaledUIMultiplier is IScaledUIAmount, IScaledUIAmountNewUIMultiplier, IScaledUIAmountConversion {
    uint256 public constant MULTIPLIER_DECIMALS = 1e18;

    /// @dev Multiplier in force until `_effectiveAt`.
    uint256 private _uiMultiplier = MULTIPLIER_DECIMALS;
    /// @dev Multiplier in force from `_effectiveAt` on. Equals `_uiMultiplier` when nothing is pending.
    uint256 private _newUIMultiplier = MULTIPLIER_DECIMALS;
    /// @dev 0 when no update has ever been scheduled or the last one was cancelled.
    uint256 private _effectiveAt;

    error InvalidMultiplier();
    error EffectiveAtNotInFuture();
    error NoPendingUpdate();

    /// @dev Schedules a new multiplier. Supersedes any update that has not yet taken effect.
    function _scheduleUIMultiplier(uint256 newMultiplier, uint256 effectiveAtTimestamp) internal {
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

    /// @dev Cancels a scheduled update that has not yet taken effect.
    function _cancelUIMultiplierUpdate() internal {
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

    /// @inheritdoc IScaledUIAmountConversion
    function toUIAmount(uint256 rawAmount) public view returns (uint256) {
        return Math.mulDiv(rawAmount, uiMultiplier(), MULTIPLIER_DECIMALS);
    }

    /// @inheritdoc IScaledUIAmountConversion
    function fromUIAmount(uint256 uiAmount) public view returns (uint256) {
        return Math.mulDiv(uiAmount, MULTIPLIER_DECIMALS, uiMultiplier());
    }
}
