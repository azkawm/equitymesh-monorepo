// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";

import {IV4Quoter} from "../test/fork/IV4Quoter.sol";
import {Fmt} from "../test/utils/Fmt.sol";
import {DeploymentLib} from "./utils/DeploymentLib.sol";
import {PriceMath} from "./utils/PriceMath.sol";

/// @notice Post-deploy check on a LIVE chain, using deployments/<chainId>.json:
///         prints pool/hook state, then the bot buys the stock with 1,000 quote units
///         ($1k mUSDT) and sells it back through EquityMeshRouter (min-out from the Quoter,
///         5-minute deadline). One stock per run: STOCK=<TICKER> (default: the first deployed).
///
///   Simulate:  STOCK=NVDA forge script script/SmokeTest.s.sol --rpc-url base_sepolia
///   Send:      STOCK=NVDA forge script script/SmokeTest.s.sol --rpc-url base_sepolia --broadcast
contract SmokeTest is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    bytes32 internal constant TAG = bytes32("equitymesh-smoke-test");
    uint256 internal constant TEST_QUOTE_IN = 1_000 * PriceMath.QUOTE_UNIT;
    uint256 internal constant SLIPPAGE_BPS = 50;

    DeploymentLib.Market internal d;

    function run() external {
        d = DeploymentLib.loadMarket(block.chainid);
        uint256 botKey = vm.envUint("BOT_PRIVATE_KEY");
        require(vm.addr(botKey) == d.bot, "BOT_PRIVATE_KEY does not match deployment's bot");

        console.log("");
        console.log(string.concat(" EquityMesh smoke test | ", d.ticker, " | ", d.chainName, " (", vm.toString(block.chainid), ")"));
        console.log("--------------------------------------------------------------");
        _logState("before");

        bool buyZeroForOne = !d.stockIsCurrency0; // input quote token is currency0 <=> zeroForOne
        uint256 minStock = _minOut(buyZeroForOne, TEST_QUOTE_IN);

        vm.startBroadcast(botKey);
        uint256 stockOut = d.router.swapExactInputSingle(
            d.key, buyZeroForOne, TEST_QUOTE_IN, minStock, block.timestamp + 300, abi.encode(TAG)
        );
        vm.stopBroadcast();
        console.log(string.concat("  BUY   ", _qt(TEST_QUOTE_IN, 2), " -> ", _stk(stockOut)));

        uint256 minQuote = _minOut(!buyZeroForOne, stockOut);
        vm.startBroadcast(botKey);
        uint256 quoteOut = d.router.swapExactInputSingle(
            d.key, !buyZeroForOne, stockOut, minQuote, block.timestamp + 300, abi.encode(TAG)
        );
        vm.stopBroadcast();
        console.log(string.concat("  SELL  ", _stk(stockOut), " -> ", _qt(quoteOut, 2)));
        console.log(string.concat("  round-trip cost ", _qt(TEST_QUOTE_IN - quoteOut, 2), " (2 x 0.30% LP fee)"));

        _logState("after");
        console.log("  result            OK");
    }

    function _minOut(bool zeroForOne, uint256 amountIn) internal returns (uint256) {
        (uint256 quoted,) = d.quoter.quoteExactInputSingle(
            IV4Quoter.QuoteExactSingleParams({
                poolKey: d.key, zeroForOne: zeroForOne, exactAmount: uint128(amountIn), hookData: ""
            })
        );
        return Math.mulDiv(quoted, 10_000 - SLIPPAGE_BPS, 10_000);
    }

    function _logState(string memory label) internal view {
        (uint160 sqrtP,,,) = d.poolManager.getSlot0(d.key.toId());
        console.log(
            string.concat(
                "  [", label, "] pool ", Fmt.units(PriceMath.priceE8(sqrtP, d.stockIsCurrency0), 8, 4),
                " ", d.quoteToken.symbol(),
                " | hook ", d.hook.paused() ? "PAUSED" : "live"
            )
        );
        console.log(
            string.concat("  [", label, "] bot  ", _qt(d.quoteToken.balanceOf(d.bot), 2), ", ", _stk(d.stock.balanceOf(d.bot)))
        );
    }

    function _qt(uint256 v, uint8 shown) internal view returns (string memory) {
        return string.concat(Fmt.units(v, PriceMath.QUOTE_DECIMALS, shown), " ", d.quoteToken.symbol());
    }

    function _stk(uint256 v) internal view returns (string memory) {
        return string.concat(Fmt.units(v, 18, 4), " ", d.stock.symbol());
    }
}
