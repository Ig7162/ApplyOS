import { describe, expect, it } from "vitest";
import { nightOf, OVERNIGHT_DEFAULTS, overnightSettingsSchema, summaryText, parksAtHandoff } from "./overnight";
import { overnightMessage } from "./push-messages";

const ny = OVERNIGHT_DEFAULTS; // 23:00–07:00 America/New_York
const at = (iso: string) => new Date(iso);

describe("overnight window", () => {
  it("crosses midnight and names the night by the date it started", () => {
    expect(nightOf(ny, at("2026-12-23T22:59:00-05:00"))).toBeNull();
    expect(nightOf(ny, at("2026-12-23T23:00:00-05:00"))).toBe("2026-12-23");
    expect(nightOf(ny, at("2026-12-24T06:59:00-05:00"))).toBe("2026-12-23");
    expect(nightOf(ny, at("2026-12-24T07:00:00-05:00"))).toBeNull();
    expect(nightOf(ny, at("2027-01-01T01:00:00-05:00"))).toBe("2026-12-31");
  });

  it("handles a window inside one day", () => {
    const day = { startMinute: 60, endMinute: 300, timeZone: "UTC" };
    expect(nightOf(day, at("2026-12-23T00:59:00Z"))).toBeNull();
    expect(nightOf(day, at("2026-12-23T04:59:00Z"))).toBe("2026-12-23");
    expect(nightOf(day, at("2026-12-23T05:00:00Z"))).toBeNull();
  });

  it("keeps wall-clock times across daylight saving", () => {
    // Spring forward, 8 March 2026: 07:00 local is 11:00Z, not 12:00Z.
    expect(nightOf(ny, at("2026-03-08T10:59:00Z"))).toBe("2026-03-07");
    expect(nightOf(ny, at("2026-03-08T11:00:00Z"))).toBeNull();
    // Fall back, 1 November 2026: both 01:30s belong to the night, which ends at 12:00Z.
    expect(nightOf(ny, at("2026-11-01T05:30:00Z"))).toBe("2026-10-31");
    expect(nightOf(ny, at("2026-11-01T06:30:00Z"))).toBe("2026-10-31");
    expect(nightOf(ny, at("2026-11-01T11:59:00Z"))).toBe("2026-10-31");
    expect(nightOf(ny, at("2026-11-01T12:00:00Z"))).toBeNull();
  });

  it("uses the user's time zone", () => {
    const now = at("2026-12-24T04:00:00Z"); // 23:00 New York, 20:00 Los Angeles, 13:00 Tokyo
    expect(nightOf(ny, now)).toBe("2026-12-23");
    expect(nightOf({ ...ny, timeZone: "America/Los_Angeles" }, now)).toBeNull();
    expect(nightOf({ ...ny, timeZone: "Asia/Tokyo" }, now)).toBeNull();
  });
});

describe("overnight settings", () => {
  const form = { enabled: true, start: "23:00", end: "07:00", timeZone: "America/New_York", maxPerNight: "10", source: "queued", fitThreshold: "80", parallel: "2" };

  it("parses the form", () => {
    expect(overnightSettingsSchema.parse(form)).toEqual({ ...OVERNIGHT_DEFAULTS, enabled: true });
  });

  it.each([
    { start: "24:00" }, { end: "23:00" }, { timeZone: "Mars/Base" }, { timeZone: "+05:00" }, { maxPerNight: "0" }, { maxPerNight: "51" },
    { source: "everything" }, { fitThreshold: "101" }, { parallel: "0" },
  ])("refuses %o", (bad) => {
    expect(overnightSettingsSchema.safeParse({ ...form, ...bad }).success).toBe(false);
  });

  it("words the summary with counts only", () => {
    const counts = { filled: 5, submitted: 2, needsYou: 3, prepared: 1, failed: 4 };
    expect(summaryText(counts)).toBe("Overnight: 2 submitted, 3 waiting for you, 4 didn't finish");
    expect(summaryText({ filled: 0, submitted: 0, needsYou: 0, prepared: 0, failed: 0 })).toBe("Overnight: nothing was filled");
    const none = { ready: 0, check: 0, answer: 0, signIn: 0 };
    const report = { ...counts, turn: { ...none, ready: 7, answer: 3 }, unfinished: 1, unsure: 0 };
    expect(summaryText(report)).toBe("Overnight: 2 submitted, 7 ready, 3 need an answer, 1 didn't finish");
    // The notification leads with what waits, and opens where it can be done.
    expect(overnightMessage(report)).toEqual({ title: "ApplyOS", body: "7 ready, 3 need an answer, 1 didn't finish, 2 submitted", url: "/review/batch" });
    expect(overnightMessage({ ...report, prepared: 0 }).url).toBe("/review");
    expect(overnightMessage({ ...report, turn: none, prepared: 0, unsure: 1 })).toEqual({ title: "ApplyOS", body: "Overnight: 2 submitted, 1 may have been sent, 1 didn't finish", url: "/review" });
  });
});

describe("ready before you wake", () => {
  const w = { enabled: true, startMinute: 23 * 60, endMinute: 7 * 60, timeZone: "America/New_York" };
  const night = new Date("2026-12-23T23:30:00-05:00");
  const day = new Date("2026-12-23T12:00:00-05:00");

  it("parks at a handoff only inside the window, with the mode on and nobody attending", () => {
    expect(parksAtHandoff(w, night, false)).toBe(true);
    expect(parksAtHandoff(w, day, false)).toBe(false);
    expect(parksAtHandoff(w, night, true)).toBe(false);
    expect(parksAtHandoff({ ...w, enabled: false }, night, false)).toBe(false);
  });
});
