/**
 * US equity regular trading session (NYSE / Nasdaq): 09:30-16:00 America/New_York, Monday to Friday,
 * minus exchange holidays, with 13:00 early closes. The stock tokens track US stocks, so outside this
 * session the reference price does not move and pools should not be arbitraged against it
 * (MARKET_HOURS=enforce). Daylight saving time is handled by the time zone database.
 *
 * The holiday list covers 2026-2027 and must be extended from the NYSE calendar
 * (https://www.nyse.com/markets/hours-calendars) before 2028; outside the covered years the session
 * is reported CLOSED (fails safe).
 */

export type SessionState = "OPEN" | "CLOSED";
export type SessionReason =
  | "REGULAR_HOURS"
  | "WEEKEND"
  | "HOLIDAY"
  | "BEFORE_OPEN"
  | "AFTER_CLOSE"
  | "OUTSIDE_CALENDAR";

export interface SessionInfo {
  state: SessionState;
  reason: SessionReason;
  /** New York local date and time, e.g. "2026-12-04" / "10:15". */
  nyDate: string;
  nyTime: string;
}

/** Full-day closures (New York dates). */
export const US_MARKET_HOLIDAYS: ReadonlySet<string> = new Set([
  // 2026
  "2026-01-01", // New Year's Day
  "2026-01-19", // Martin Luther King Jr. Day
  "2026-02-16", // Washington's Birthday
  "2026-04-03", // Good Friday
  "2026-05-25", // Memorial Day
  "2026-06-19", // Juneteenth
  "2026-07-03", // Independence Day (observed)
  "2026-09-07", // Labor Day
  "2026-11-26", // Thanksgiving Day
  "2026-12-25", // Christmas Day
  // 2027
  "2027-01-01", // New Year's Day
  "2027-01-18", // Martin Luther King Jr. Day
  "2027-02-15", // Washington's Birthday
  "2027-03-26", // Good Friday
  "2027-05-31", // Memorial Day
  "2027-06-18", // Juneteenth (observed)
  "2027-07-05", // Independence Day (observed)
  "2027-09-06", // Labor Day
  "2027-11-25", // Thanksgiving Day
  "2027-12-24", // Christmas Day (observed)
]);

/** Early closes at 13:00 New York time. */
export const US_MARKET_EARLY_CLOSES: ReadonlySet<string> = new Set([
  "2026-11-27", // day after Thanksgiving
  "2026-12-24", // Christmas Eve
  "2027-11-26", // day after Thanksgiving
]);

export const CALENDAR_YEARS: readonly number[] = [2026, 2027];

const OPEN_MIN = 9 * 60 + 30;
const CLOSE_MIN = 16 * 60;
const EARLY_CLOSE_MIN = 13 * 60;

const nyFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  weekday: "short",
  hourCycle: "h23",
});

function nyParts(at: Date) {
  const p = Object.fromEntries(nyFormat.formatToParts(at).map((x) => [x.type, x.value]));
  return {
    year: Number(p.year),
    date: `${p.year}-${p.month}-${p.day}`,
    time: `${p.hour}:${p.minute}`,
    minutes: Number(p.hour) * 60 + Number(p.minute),
    weekday: p.weekday as string,
  };
}

export function usMarketSession(at: Date): SessionInfo {
  const ny = nyParts(at);
  const info = (state: SessionState, reason: SessionReason): SessionInfo => ({ state, reason, nyDate: ny.date, nyTime: ny.time });

  if (!CALENDAR_YEARS.includes(ny.year)) return info("CLOSED", "OUTSIDE_CALENDAR");
  if (ny.weekday === "Sat" || ny.weekday === "Sun") return info("CLOSED", "WEEKEND");
  if (US_MARKET_HOLIDAYS.has(ny.date)) return info("CLOSED", "HOLIDAY");
  if (ny.minutes < OPEN_MIN) return info("CLOSED", "BEFORE_OPEN");
  const close = US_MARKET_EARLY_CLOSES.has(ny.date) ? EARLY_CLOSE_MIN : CLOSE_MIN;
  if (ny.minutes >= close) return info("CLOSED", "AFTER_CLOSE");
  return info("OPEN", "REGULAR_HOURS");
}
