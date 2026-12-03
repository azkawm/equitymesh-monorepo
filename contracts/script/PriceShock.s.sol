// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console} from "forge-std/Script.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";

import {IPoolManager} from "@uniswap/v4-core/src/interfaces/IPoolManager.sol";
import {StateLibrary} from "@uniswap/v4-core/src/libraries/StateLibrary.sol";
import {SqrtPriceMath} from "@uniswap/v4-core/src/libraries/SqrtPriceMath.sol";
import {PoolKey} from "@uniswap/v4-core/src/types/PoolKey.sol";
import {PoolId, PoolIdLibrary} from "@uniswap/v4-core/src/types/PoolId.sol";

import {IV4Quoter} from "../test/fork/IV4Quoter.sol";
import {Fmt} from "../test/utils/Fmt.sol";
import {DeploymentLib} from "./utils/DeploymentLib.sol";
import {PriceMath} from "./utils/PriceMath.sol";
import {Parse} from "./utils/Parse.sol";

/// @notice Noise trader: pushes one stock/quote pool on this chain (e.g. mNVDA/mUSDT) to a target price
///         by swapping through EquityMeshRouter. Creates (or removes) a cross-chain gap for the demo.
///         The oracle is NOT changed: only the pool moves.
///
///   STOCK=NVDA SHOCK_TARGET=184.6 forge script script/PriceShock.s.sol --rpc-url base_sepolia             (simulate)
///   STOCK=NVDA SHOCK_TARGET=184.6 forge script script/PriceShock.s.sol --rpc-url base_sepolia --broadcast (send)
///   STOCK=NVDA SHOCK_TARGET=181 ...  resets the pool back to the reference price.
///   SHOCK_TARGET is a price in USD. Unset = oracle price +2%. STOCK unset = the first deployed stock.
///
/// The swap size is computed exactly from the pool's liquidity (Uniswap SqrtPriceMath), grossed up
/// for the LP fee, and split into several swaps if it exceeds the hook's per-swap limit.
contract PriceShock is Script {
    using PoolIdLibrary for PoolKey;
    using StateLibrary for IPoolManager;

    uint256 internal constant MAX_SHOCK_BPS = 2_000; // target must be within +/-20% of the oracle
    uint256 internal constant TOLERANCE_BPS = 1; // stop when pool is within 0.01% of target
    uint256 internal constant SLIPPAGE_BPS = 50;
    uint256 internal constant MAX_SWAPS = 20;
    bytes32 internal constant TAG = bytes32("equitymesh-noise-trader");

    DeploymentLib.Market internal d;
    uint256 internal noiseKey;
    uint256 internal targetE8;

    function run() external {
        d = DeploymentLib.loadMarket(block.chainid);
        noiseKey = vm.envUint("NOISE_TRADER_PRIVATE_KEY");
        require(vm.addr(noiseKey) == d.noiseTrader, "NOISE_TRADER_PRIVATE_KEY does not match deployment");

        uint256 oracleE8 = _oracleE8();
        string memory target = vm.envOr("SHOCK_TARGET", string(""));
        targetE8 = bytes(target).length > 0 ? Parse.decimal(target, 8) : Math.mulDiv(oracleE8, 10_200, 10_000);
        require(
            _diffBps(targetE8, oracleE8) <= MAX_SHOCK_BPS, "target is more than 20% away from the oracle price"
        );

        console.log("");
        console.log("==============================================================");
        console.log(string.concat(" Price shock | ", d.ticker, " | ", d.chainName, " (", vm.toString(block.chainid), ")"));
        console.log("==============================================================");
        _kv(string.concat("Oracle ", d.stockOracle.description()), _px(oracleE8));
        _kv("Pool before", string.concat(_px(_poolE8()), "  (", _vsOracle(_poolE8(), oracleE8), " vs oracle)"));
        _kv("Target", string.concat(_px(targetE8), "  (", _vsOracle(targetE8, oracleE8), " vs oracle)"));
        console.log("--------------------------------------------------------------");

        uint256 swaps;
        uint160 targetSqrt = PriceMath.sqrtPriceX96(targetE8, d.stockIsCurrency0);
        while (swaps < MAX_SWAPS && _diffBps(_poolE8(), targetE8) > TOLERANCE_BPS) {
            _step(targetSqrt, ++swaps);
        }

        console.log("--------------------------------------------------------------");
        uint256 afterE8 = _poolE8();
        _kv("Pool after", string.concat(_px(afterE8), "  (", _vsOracle(afterE8, oracleE8), " vs oracle)"));
        _kv("Swaps sent", Fmt.commas(swaps));
        _kv(
            "Noise trader left",
            string.concat(_qt(d.quoteToken.balanceOf(d.noiseTrader)), " | ", _stk(d.stock.balanceOf(d.noiseTrader)))
        );
        require(_diffBps(afterE8, targetE8) <= TOLERANCE_BPS, "did not reach target (MAX_SWAPS hit)");
    }

    /// @dev One swap toward the target, capped by the hook's per-swap limits.
    function _step(uint160 targetSqrt, uint256 n) internal {
        PoolId id = d.key.toId();
        (uint160 sqrtP,,,) = d.poolManager.getSlot0(id);
        uint128 liquidity = d.poolManager.getLiquidity(id);
        bool zeroForOne = targetSqrt < sqrtP; // selling currency0 lowers sqrtP

        // Exact input needed to move sqrtP to target, then gross up for the LP fee (taken from input).
        uint256 needed = zeroForOne
            ? SqrtPriceMath.getAmount0Delta(targetSqrt, sqrtP, liquidity, true)
            : SqrtPriceMath.getAmount1Delta(sqrtP, targetSqrt, liquidity, true);
        uint256 amountIn = Math.mulDiv(needed, 1e6, 1e6 - d.key.fee, Math.Rounding.Ceil);

        (uint256 amountOut, uint256 capped) = _capToHookLimits(zeroForOne, amountIn);
        amountIn = capped;

        bool stockIn = zeroForOne == d.stockIsCurrency0;
        uint256 balance = stockIn ? d.stock.balanceOf(d.noiseTrader) : d.quoteToken.balanceOf(d.noiseTrader);
        require(balance >= amountIn, "noise trader has insufficient inventory for this shock");

        vm.startBroadcast(noiseKey);
        uint256 received = d.router.swapExactInputSingle(
            d.key,
            zeroForOne,
            amountIn,
            Math.mulDiv(amountOut, 10_000 - SLIPPAGE_BPS, 10_000),
            block.timestamp + 300,
            abi.encode(TAG)
        );
        vm.stopBroadcast();

        console.log(
            string.concat(
                "  swap #",
                Fmt.commas(n),
                "  ",
                stockIn ? _stk(amountIn) : _qt(amountIn),
                " -> ",
                stockIn ? _qt(received) : _stk(received),
                "   pool now ",
                _px(_poolE8())
            )
        );
    }

    /// @return amountOut quoted output for the (possibly reduced) input
    /// @return amountIn  input reduced so neither side exceeds the hook's per-swap limit
    function _capToHookLimits(bool zeroForOne, uint256 amountIn) internal returns (uint256 amountOut, uint256) {
        (uint128 max0, uint128 max1) = d.hook.swapLimits(d.key.toId());
        uint256 inCap = zeroForOne ? max0 : max1;
        uint256 outCap = zeroForOne ? max1 : max0;
        if (inCap != 0 && amountIn > inCap) amountIn = Math.mulDiv(inCap, 99, 100);

        amountOut = _quote(zeroForOne, amountIn);
        if (outCap != 0 && amountOut > outCap) {
            amountIn = Math.mulDiv(amountIn, Math.mulDiv(outCap, 99, 100), amountOut);
            amountOut = _quote(zeroForOne, amountIn);
        }
        return (amountOut, amountIn);
    }

    function _quote(bool zeroForOne, uint256 amountIn) internal returns (uint256 out) {
        (out,) = d.quoter.quoteExactInputSingle(
            IV4Quoter.QuoteExactSingleParams({
                poolKey: d.key,
                zeroForOne: zeroForOne,
                exactAmount: uint128(amountIn),
                hookData: ""
            })
        );
    }

    // ------------------------------------------------------------------

    function _poolE8() internal view returns (uint256) {
        (uint160 sqrtP,,,) = d.poolManager.getSlot0(d.key.toId());
        return PriceMath.priceE8(sqrtP, d.stockIsCurrency0);
    }

    function _oracleE8() internal view returns (uint256) {
        (, int256 answer,,,) = d.stockOracle.latestRoundData();
        return uint256(answer);
    }

    function _diffBps(uint256 a, uint256 b) internal pure returns (uint256) {
        uint256 diff = a > b ? a - b : b - a;
        return Math.mulDiv(diff, 10_000, b);
    }

    function _vsOracle(uint256 priceE8, uint256 oracleE8) internal pure returns (string memory) {
        return Fmt.pct((int256(priceE8) - int256(oracleE8)) * 10_000 / int256(oracleE8));
    }

    function _kv(string memory k, string memory v) internal pure {
        console.log(string.concat("  ", Fmt.padRight(k, 20), v));
    }

    /// @dev Prices are quote-token units per stock token, e.g. "184.6000 mUSDT".
    function _px(uint256 e8) internal view returns (string memory) {
        return string.concat(Fmt.units(e8, 8, 4), " ", d.quoteToken.symbol());
    }

    function _qt(uint256 v) internal view returns (string memory) {
        return string.concat(Fmt.units(v, PriceMath.QUOTE_DECIMALS, 2), " ", d.quoteToken.symbol());
    }

    function _stk(uint256 v) internal view returns (string memory) {
        return string.concat(Fmt.units(v, 18, 4), " ", d.stock.symbol());
    }
}
