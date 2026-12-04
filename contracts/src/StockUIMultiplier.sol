// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {
    IScaledUIAmount,
    IScaledUIAmountNewUIMultiplier,
    IScaledUIAmountConversion,
    IScaledUIAmountBalances
} from "./interfaces/IScaledUIAmount.sol";
import {ScaledUIMultiplier} from "./ScaledUIMultiplier.sol";

/// @title StockUIMultiplier
/// @notice ERC-8056 (Scaled UI Amount) companion for a stock token that cannot implement the
///         extension itself, e.g. a Hedera HTS token (its code is fixed by the network). Holds the
///         display multiplier for `token` and converts its raw balances; same rules as MockStock8056.
/// @dev TransferWithUIAmount is not emitted: the token's transfers do not pass through this contract.
contract StockUIMultiplier is ERC165, Ownable, ScaledUIMultiplier, IScaledUIAmountBalances {
    /// @notice The stock token this multiplier applies to (an HTS token's EVM address on Hedera).
    IERC20 public immutable token;

    error ZeroToken();

    constructor(IERC20 token_, address initialOwner) Ownable(initialOwner) {
        if (address(token_) == address(0)) revert ZeroToken();
        token = token_;
    }

    /// @notice Schedule a new UI multiplier. Supersedes any update that has not yet taken effect.
    function setUIMultiplier(uint256 newMultiplier, uint256 effectiveAtTimestamp) external onlyOwner {
        _scheduleUIMultiplier(newMultiplier, effectiveAtTimestamp);
    }

    /// @notice Cancel a scheduled multiplier update that has not yet taken effect.
    function cancelUIMultiplierUpdate() external onlyOwner {
        _cancelUIMultiplierUpdate();
    }

    /// @inheritdoc IScaledUIAmountBalances
    function balanceOfUI(address account) external view returns (uint256) {
        return toUIAmount(token.balanceOf(account));
    }

    /// @inheritdoc IScaledUIAmountBalances
    function totalSupplyUI() external view returns (uint256) {
        return toUIAmount(token.totalSupply());
    }

    function supportsInterface(bytes4 interfaceId) public view override returns (bool) {
        return interfaceId == type(IScaledUIAmount).interfaceId
            || interfaceId == type(IScaledUIAmountNewUIMultiplier).interfaceId
            || interfaceId == type(IScaledUIAmountConversion).interfaceId
            || interfaceId == type(IScaledUIAmountBalances).interfaceId || super.supportsInterface(interfaceId);
    }
}
