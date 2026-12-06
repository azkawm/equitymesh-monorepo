import { quoterAbi } from "./abis";
import type { VenueClients } from "./clients";
import { zeroForOneFor } from "../math/swap";
import { quoteSaucer } from "./saucer";

/**
 * Live quote from the chain's V4Quoter. The quoter is not a view function (it simulates the
 * swap and reverts internally), so it is called with eth_call via simulateContract.
 * Runs through the pool's hook, so a paused hook makes the quote fail.
 */
export async function quoteExactIn(vc: VenueClients, quoteToStock: boolean, amountIn: bigint): Promise<bigint> {
  const venue = vc.venue;
  if (venue.venueType === "saucerswap-v2") return quoteSaucer({ venue, publicClient: vc.publicClient }, vc.walletClient.account.address, quoteToStock, amountIn);
  const d = venue.deployment;
  const { result } = await vc.publicClient.simulateContract({
    address: d.quoter,
    abi: quoterAbi,
    functionName: "quoteExactInputSingle",
    args: [
      {
        poolKey: venue.poolKey,
        zeroForOne: zeroForOneFor(d.stockIsCurrency0, quoteToStock),
        exactAmount: amountIn,
        hookData: "0x",
      },
    ],
  });
  return result[0];
}

/** QuoteFn bound to a set of venues, addressed by chain id. */
export function makeQuoteFn(clients: VenueClients[]) {
  return (chainId: number, quoteToStock: boolean, amountIn: bigint): Promise<bigint> => {
    const vc = clients.find((c) => c.venue.chainId === chainId);
    if (!vc) throw new Error(`no venue for chain ${chainId}`);
    return quoteExactIn(vc, quoteToStock, amountIn);
  };
}
