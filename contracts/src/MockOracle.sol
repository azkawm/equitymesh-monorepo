// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";

/// @title MockOracle
/// @notice Testnet-only price feed with a Chainlink AggregatorV3-style read interface
///         (`decimals`, `description`, `latestRoundData`). Non-upgradeable.
/// @dev The owner pushes prices manually. Swapping this for a real feed later only requires
///      pointing consumers at a contract that exposes the same read functions.
contract MockOracle is Ownable {
    uint8 public immutable decimals;
    string public description;

    uint80 private _roundId;
    int256 private _answer;
    uint256 private _updatedAt;

    event PriceUpdated(uint80 indexed roundId, int256 answer, uint256 updatedAt);

    error InvalidPrice();

    constructor(string memory description_, uint8 decimals_, int256 initialAnswer, address initialOwner)
        Ownable(initialOwner)
    {
        description = description_;
        decimals = decimals_;
        _setPrice(initialAnswer);
    }

    function setPrice(int256 answer) external onlyOwner {
        _setPrice(answer);
    }

    function latestRoundData()
        external
        view
        returns (uint80 roundId, int256 answer, uint256 startedAt, uint256 updatedAt, uint80 answeredInRound)
    {
        return (_roundId, _answer, _updatedAt, _updatedAt, _roundId);
    }

    function _setPrice(int256 answer) private {
        if (answer <= 0) revert InvalidPrice();
        unchecked {
            ++_roundId;
        }
        _answer = answer;
        _updatedAt = block.timestamp;
        emit PriceUpdated(_roundId, answer, block.timestamp);
    }
}
