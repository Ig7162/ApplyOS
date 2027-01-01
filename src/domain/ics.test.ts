import { describe, expect, it } from "vitest";
import { calendarFile, zonedToUtc } from "./ics";

const now = new Date("2027-01-01T12:00:00Z");

describe("zonedToUtc", () => {
  it("reads a wall-clock time in the user's zone, winter and summer", () => {
    expect(zonedToUtc("2027-01-05T14:30", "America/New_York")?.toISOString()).toBe("2027-01-05T19:30:00.000Z");
    expect(zonedToUtc("2027-07-05T14:30", "America/New_York")?.toISOString()).toBe("2027-07-05T18:30:00.000Z");
    expect(zonedToUtc("2027-07-05T14:30", "UTC")?.toISOString()).toBe("2027-07-05T14:30:00.000Z");
  });
  it("refuses what is not a time", () => {
    expect(zonedToUtc("2027-02-30T10:00", "UTC")).toBeNull();
    expect(zonedToUtc("tomorrow", "UTC")).toBeNull();
  });
});

describe("calendarFile", () => {
  it("writes a one-hour interview", () => {
    const text = calendarFile({ uid: "a-interview", title: "Interview: Acme", start: new Date("2027-01-05T19:30:00Z") }, now);
    expect(text.split("\r\n")).toEqual([
      "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//ApplyOS//EN", "BEGIN:VEVENT", "UID:a-interview@applyos", "DTSTAMP:20270101T120000Z",
      "DTSTART:20270105T193000Z", "DTEND:20270105T203000Z", "SUMMARY:Interview: Acme", "END:VEVENT", "END:VCALENDAR", "",
    ]);
  });
  it("writes a deadline as a whole day", () => {
    const text = calendarFile({ uid: "a-offer", title: "Decide", day: "2027-01-31" }, now);
    expect(text).toContain("DTSTART;VALUE=DATE:20270131\r\nDTEND;VALUE=DATE:20270201\r\n");
  });
  it("escapes the title so it cannot add lines, and folds long ones at 75 bytes", () => {
    const text = calendarFile({ uid: "x", title: `a;b,c\\d\nEND:VEVENT ${"é".repeat(80)}`, day: "2027-01-31" }, now);
    expect(text).toContain("SUMMARY:a\\;b\\,c\\\\d\\nEND:VEVENT");
    expect(text.split("\r\n").filter((l) => l === "END:VEVENT")).toHaveLength(1);
    for (const line of text.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(text.replace(/\r\n /g, "")).toContain("é".repeat(80));
  });
});
