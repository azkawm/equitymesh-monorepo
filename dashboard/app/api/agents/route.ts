import { readFleet } from "../../../lib/server/ens";
import { HttpError, route } from "../../../lib/server/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The agent fleet as ENS describes it (docs/ENS.md): read live from ENSv2 on Sepolia, cached for a
 * minute. The list of agents, their wallets, endpoints and the bot's self-published status are all
 * ENS records; this route adds nothing of its own.
 */
export const GET = route(async () => {
  try {
    return await readFleet();
  } catch (err) {
    throw new HttpError(502, `could not read the fleet from ENS: ${err instanceof Error ? err.message.split("\n")[0] : "unknown error"}`);
  }
});
