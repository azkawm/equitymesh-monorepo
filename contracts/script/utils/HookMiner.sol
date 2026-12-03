// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Hooks} from "@uniswap/v4-core/src/libraries/Hooks.sol";

/// @notice Finds a CREATE2 salt so the deployed hook address encodes the required permission flags
///         in its lowest 14 bits (Uniswap v4 reads hook permissions from the address).
library HookMiner {
    uint256 internal constant MAX_LOOP = 200_000; // expected ~16,384 tries for a full 14-bit match

    /// @param deployer  the address that will execute CREATE2 (a factory, or the deploying contract)
    function find(address deployer, uint160 flags, bytes memory creationCode, bytes memory constructorArgs)
        internal
        pure
        returns (address hookAddress, bytes32 salt)
    {
        return findFrom(deployer, flags, creationCode, constructorArgs, 0);
    }

    /// @notice Same as `find`, starting the search at `startSalt` (e.g. to skip an address already in use).
    function findFrom(
        address deployer,
        uint160 flags,
        bytes memory creationCode,
        bytes memory constructorArgs,
        uint256 startSalt
    ) internal pure returns (address hookAddress, bytes32 salt) {
        flags = flags & Hooks.ALL_HOOK_MASK;
        bytes32 initCodeHash = keccak256(abi.encodePacked(creationCode, constructorArgs));
        for (uint256 i = startSalt; i < startSalt + MAX_LOOP; i++) {
            salt = bytes32(i);
            hookAddress = computeAddress(deployer, salt, initCodeHash);
            if (uint160(hookAddress) & Hooks.ALL_HOOK_MASK == flags) return (hookAddress, salt);
        }
        revert("HookMiner: no salt found");
    }

    function computeAddress(address deployer, bytes32 salt, bytes32 initCodeHash) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), deployer, salt, initCodeHash)))));
    }
}
