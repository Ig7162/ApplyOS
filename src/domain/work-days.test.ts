import { describe, expect, it } from "vitest";
import { isWorkDay, nextWorkDay, startDay, workDayFrom } from "./work-days";

const at = (iso: string) => new Date(iso);

describe("the next work day", () => {
  it.each([
    ["a Tuesday", "2026-12-29T15:00:00Z", "2026-12-30"],
    ["a Friday", "2026-12-04T15:00:00Z", "2026-12-07"],
    ["before Christmas and a weekend", "2026-12-24T15:00:00Z", "2026-12-28"],
    ["before New Year's Day and a weekend", "2026-12-31T15:00:00Z", "2027-01-04"],
    ["before Martin Luther King Jr. Day", "2027-01-15T15:00:00Z", "2027-01-19"],
    ["late in the evening, tomorrow already in UTC", "2026-12-30T03:30:00Z", "2026-12-30"],
  ])("%s", (_name, now, want) => {
    expect(nextWorkDay(at(now))).toBe(want);
  });

  it("knows the federal holidays, on the day they are observed", () => {
    for (const day of [
      "2027-01-01", "2027-01-18", "2027-02-15", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-10-11", "2027-11-11", "2027-11-25", "2027-12-24",
      // January 1, 2028 is a Saturday.
      "2027-12-31",
    ]) expect(isWorkDay(day), day).toBe(false);
    for (const day of ["2027-01-04", "2027-05-28", "2027-11-26", "2027-12-23"]) expect(isWorkDay(day), day).toBe(true);
  });

  it("keeps a saved day that is ahead, moved off a weekend, and replaces one that has come", () => {
    const now = at("2026-12-29T15:00:00Z");
    expect(startDay("2027-01-11", now)).toBe("2027-01-11");
    expect(startDay("2027-01-16", now)).toBe("2027-01-19");
    expect(startDay("2026-12-27", now)).toBe("2026-12-30");
    expect(startDay("2026-12-29", now)).toBe("2026-12-30");
    expect(workDayFrom("2027-01-02")).toBe("2027-01-04");
  });
});
