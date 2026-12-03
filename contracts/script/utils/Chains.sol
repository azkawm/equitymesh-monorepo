// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Testnets EquityMesh runs on. `rpcAlias` matches [rpc_endpoints] in foundry.toml.
///         Uniswap v4 addresses from https://docs.uniswap.org/contracts/v4/deployments
library Chains {
    struct Chain {
        string name;
        string rpcAlias;
        string rpcEnv;
        string rpcDefault; // public fallback (often rate-limited)
        uint256 chainId;
        address poolManager;
        address quoter;
        address stateView;
    }

    /// @dev Active deployment targets: two OP-stack L2s plus Ethereum Sepolia (L1, re-added for the
    ///      mIDR deployment, kept for mUSDT; slower blocks and higher gas, so trades with a Sepolia leg need bigger gaps).
    function all() internal pure returns (Chain[] memory c) {
        c = new Chain[](3);
        c[0] = Chain({
            name: "Base Sepolia",
            rpcAlias: "base_sepolia",
            rpcEnv: "BASE_SEPOLIA_RPC_URL",
            rpcDefault: "https://base-sepolia-rpc.publicnode.com",
            chainId: 84532,
            poolManager: 0x05E73354cFDd6745C338b50BcFDfA3Aa6fA03408,
            quoter: 0x5e6B8B8AFA7e5CEF6C09dd2A67aBA9FB12C75623,
            stateView: 0x571291b572ed32ce6751a2Cb2486EbEe8DEfB9B4
        });
        c[1] = Chain({
            name: "Unichain Sepolia",
            rpcAlias: "unichain_sepolia",
            rpcEnv: "UNICHAIN_SEPOLIA_RPC_URL",
            rpcDefault: "https://sepolia.unichain.org",
            chainId: 1301,
            poolManager: 0x00B036B58a818B1BC34d502D3fE730Db729e62AC,
            quoter: 0x572B9cDBcd8c2b8F3Fe849B9d250F35284455d7f,
            stateView: 0xc199F1072a74D4e905ABa1A84d9a45E2546B6222
        });
        c[2] = Chain({
            name: "Sepolia",
            rpcAlias: "sepolia",
            rpcEnv: "SEPOLIA_RPC_URL",
            rpcDefault: "https://ethereum-sepolia-rpc.publicnode.com",
            chainId: 11155111,
            poolManager: 0xE03A1074c86CFeDd5C142C4F04F1a1536e203543,
            quoter: 0x68aFa8b853cAa7a2D40B0F6AEE5C4DbC147C8244,
            stateView: 0xE1Dd9c3fA50EDB962E442f60DfBc432e24537E4C
        });
    }

    function byId(uint256 chainId) internal pure returns (Chain memory) {
        Chain[] memory c = all();
        for (uint256 i; i < c.length; i++) {
            if (c[i].chainId == chainId) return c[i];
        }
        revert("Chains: unsupported chain id");
    }
}
