// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ForkArbBase} from "./ForkArbBase.sol";

/// @notice Deterministic cross-chain arbitrage scenarios on forks of Base Sepolia and Unichain
///         Sepolia (the two L2s of the live deployment), using the real Uniswap v4
///         PoolManager + Quoter on each chain. Venue 0 = Base Sepolia, venue 1 = Unichain Sepolia.
///
/// Run:   forge test --match-path "test/fork/*" -vv -j 1
/// RPCs:  BASE_SEPOLIA_RPC_URL / UNICHAIN_SEPOLIA_RPC_URL from .env (public fallbacks if empty).
///
/// Pool prices are set as deviations (bps) from the MockOracle reference price (180 USD).
contract CrossChainArbForkTest is ForkArbBase {
    /// Large gap (Base -2.00%, Unichain +2.00%): profitable after every cost -> executed.
    function test_Scenario1_Profit() public {
        _setUpMarkets({devBase: -200, devUnichain: 200});
        Result memory r = _runCycle("Scenario 1: PROFIT");

        assertTrue(r.proposed, "should propose");
        assertTrue(r.approved, "should approve");
        assertTrue(r.executed, "should execute");
        assertEq(r.reason, "APPROVED");
        assertEq(r.buy, 0, "buy on Base Sepolia");
        assertEq(r.sell, 1, "sell on Unichain Sepolia");
        assertGt(r.act.net, 0, "realized net profit should be positive");
        assertLt(r.gapAfterBps, r.gapBeforeBps, "arbitrage should narrow the gap");
        assertEq(r.hookEvents, 2, "hook should log both legs");
    }

    /// Small gap (0.75%): beats LP fees (gross > 0) but the rebalance reserve + gas eat it -> rejected.
    function test_Scenario2_GrossProfitNetLoss() public {
        _setUpMarkets({devBase: -40, devUnichain: 35});
        Result memory r = _runCycle("Scenario 2: GROSS PROFIT, NET LOSS");

        assertTrue(r.proposed, "strategy sees a gross edge");
        assertGt(r.est.gross, 0, "gross profit should be positive");
        assertLt(r.est.net, 0, "net should be negative after costs");
        assertFalse(r.approved, "risk engine should reject");
        assertFalse(r.executed, "nothing should execute");
        assertEq(r.reason, "NET_PROFIT_BELOW_MINIMUM");
    }

    /// Tiny gap (0.40%): smaller than round-trip LP fees (0.60%) -> no proposal at all.
    function test_Scenario3_NoProfit() public {
        _setUpMarkets({devBase: -20, devUnichain: 20});
        Result memory r = _runCycle("Scenario 3: NO PROFIT");

        assertFalse(r.proposed, "strategy should not propose");
        assertFalse(r.executed, "nothing should execute");
        assertEq(r.reason, "NO_GROSS_EDGE");
    }

    /// Same prices as Scenario 1, but Unichain's hook is paused (emergency stop).
    /// With only one live venue left there is nothing to arbitrage, so the bot stands down
    /// instead of trading into a paused pool.
    function test_Scenario4_PausedVenueStopsTrading() public {
        _setUpMarkets({devBase: -200, devUnichain: 200});
        _pauseVenue(1); // Unichain Sepolia
        Result memory r = _runCycle("Scenario 4: VENUE PAUSED BY HOOK");

        assertFalse(r.proposed, "no proposal with a single active venue");
        assertFalse(r.executed, "nothing should execute");
        assertEq(r.reason, "INSUFFICIENT_ACTIVE_VENUES");
    }
}
