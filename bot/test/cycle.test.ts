import { describe, expect, it } from "vitest";
import { choose, type MarketEvaluation } from "../src/cycle";
import type { Costs } from "../src/math/costs";
import type { RiskVerdict } from "../src/risk/riskEngine";
import type { Proposal } from "../src/strategy/types";
import { market, QUOTE, venue } from "./fixtures";

const snap = (t: string) => market([venue(84532, 180_00000000n), venue(1301, 181_00000000n)], t);

function ev(ticker: string, status: MarketEvaluation["status"], opts: { net?: bigint; gross?: bigint } = {}): MarketEvaluation {
  const approved = status === "APPROVED";
  return {
    ticker,
    snapshot: snap(ticker),
    proposal: opts.gross === undefined ? null : ({ action: "ARBITRAGE", expectedGross: opts.gross } as Proposal),
    verdict:
      status === "APPROVED" || status === "REJECTED"
        ? ({ approved, reasonCode: approved ? "APPROVED" : "NET_PROFIT_BELOW_MINIMUM", estimated: { net: opts.net ?? 0n } as Costs } as RiskVerdict)
        : null,
    status,
    reasonCode: approved ? "APPROVED" : status === "REJECTED" ? "NET_PROFIT_BELOW_MINIMUM" : "NO_GROSS_EDGE",
  };
}

describe("cycle: which stock the cycle acts on (at most one trade)", () => {
  it("executes the approved stock with the best estimated net", () => {
    const pick = choose([
      ev("NVDA", "APPROVED", { net: 12n * QUOTE, gross: 20n * QUOTE }),
      ev("AAPL", "APPROVED", { net: 30n * QUOTE, gross: 35n * QUOTE }),
      ev("MSFT", "REJECTED", { net: -1n * QUOTE, gross: 90n * QUOTE }),
    ]);
    expect(pick?.ticker).toBe("AAPL");
  });

  it("without an approval, reports the rejected stock with the largest quoted gross", () => {
    const pick = choose([ev("NVDA", "REJECTED", { gross: 1n * QUOTE }), ev("ZM", "REJECTED", { gross: 3n * QUOTE }), ev("AAPL", "NO_ACTION")]);
    expect(pick?.ticker).toBe("ZM");
  });

  it("nothing stands out when no stock has an opportunity", () => {
    expect(choose([ev("NVDA", "NO_ACTION"), ev("AAPL", "FAILED")])).toBeNull();
    expect(choose([])).toBeNull();
  });
});
