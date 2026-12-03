import { describe, expect, it } from "vitest";
import { usMarketSession } from "../src/market/usSession";

const at = (iso: string) => usMarketSession(new Date(iso));

describe("US market session (NYSE regular hours, America/New_York)", () => {
  it("open 09:30-16:00 New York on a normal weekday (winter: UTC-5)", () => {
    expect(at("2026-12-04T15:00:00Z")).toEqual({ state: "OPEN", reason: "REGULAR_HOURS", nyDate: "2026-12-04", nyTime: "10:00" });
    expect(at("2026-12-04T14:29:00Z").reason).toBe("BEFORE_OPEN");
    expect(at("2026-12-04T14:30:00Z").state).toBe("OPEN");
    expect(at("2026-12-04T20:59:00Z").state).toBe("OPEN");
    expect(at("2026-12-04T21:00:00Z").reason).toBe("AFTER_CLOSE");
  });

  it("follows daylight saving time (summer: UTC-4)", () => {
    expect(at("2026-07-06T13:29:00Z").reason).toBe("BEFORE_OPEN");
    expect(at("2026-07-06T13:30:00Z").state).toBe("OPEN");
    expect(at("2026-07-06T19:59:00Z").state).toBe("OPEN");
    expect(at("2026-07-06T20:00:00Z").reason).toBe("AFTER_CLOSE");
  });

  it("closed on weekends, also in New York's evening of a UTC Monday", () => {
    expect(at("2026-12-05T15:00:00Z").reason).toBe("WEEKEND"); // Saturday
    expect(at("2026-12-07T03:00:00Z")).toMatchObject({ reason: "WEEKEND", nyDate: "2026-12-06" }); // Sunday 22:00 NY
  });

  it("closed on exchange holidays", () => {
    expect(at("2026-11-26T16:00:00Z").reason).toBe("HOLIDAY"); // Thanksgiving
    expect(at("2026-12-25T16:00:00Z").reason).toBe("HOLIDAY"); // Christmas
    expect(at("2027-03-26T15:00:00Z").reason).toBe("HOLIDAY"); // Good Friday 2027
    expect(at("2027-07-05T15:00:00Z").reason).toBe("HOLIDAY"); // Independence Day observed
  });

  it("closes at 13:00 New York on early-close days", () => {
    expect(at("2026-12-24T17:59:00Z").state).toBe("OPEN"); // 12:59
    expect(at("2026-12-24T18:00:00Z").reason).toBe("AFTER_CLOSE"); // 13:00
    expect(at("2026-11-27T18:30:00Z").reason).toBe("AFTER_CLOSE"); // day after Thanksgiving
  });

  it("fails safe (CLOSED) outside the years the holiday list covers", () => {
    expect(at("2028-01-04T15:00:00Z").reason).toBe("OUTSIDE_CALENDAR");
  });
});
