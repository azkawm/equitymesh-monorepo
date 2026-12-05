// Human names for a cycle. The UUID stays the route and the record's key; people find a cycle by
// when it ran: the bot starts one every 15 s, so the start time to the second names it.

const day = (iso: string, year: boolean) =>
  new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}), timeZone: "UTC" });

/** Page heading: "Dec 5, 2026 · 13:31:17 UTC". */
export const cycleHeading = (startedAt: string) => `${day(startedAt, true)} · ${startedAt.slice(11, 19)} UTC`;

/** Browser tab: "Cycle Dec 5 13:31:17 UTC". */
export const cycleTabTitle = (startedAt: string) => `Cycle ${day(startedAt, false)} ${startedAt.slice(11, 19)} UTC`;
