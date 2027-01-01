import { describe, expect, it } from "vitest";
import { countSince, doneTodayText, firstWeek, sinceItems, startOfDay, visitWindow, VISIT_GAP_MS } from "./today";

const now = new Date("2027-01-01T18:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);

describe("visitWindow", () => {
  it("has no news on the first look", () => {
    expect(visitWindow({ seenAt: null, sinceAt: null }, now)).toEqual({ since: null, next: { seenAt: now, sinceAt: null } });
  });

  it("starts a new visit from the last look after a gap", () => {
    const seenAt = ago(VISIT_GAP_MS + 1);
    expect(visitWindow({ seenAt, sinceAt: ago(1e9) }, now)).toEqual({ since: seenAt, next: { seenAt: now, sinceAt: seenAt } });
  });

  it("keeps the same news while the visit goes on", () => {
    const sinceAt = ago(1e8);
    expect(visitWindow({ seenAt: ago(60_000), sinceAt }, now)).toEqual({ since: sinceAt, next: { seenAt: now, sinceAt } });
  });
});

describe("countSince", () => {
  it("counts only what happened after the last visit, by where it stands", () => {
    const since = ago(3_600_000);
    const forms = [
      { ending: "READY" as const, at: ago(60_000) },
      { ending: "CHECK" as const, at: ago(60_000) },
      { ending: "SIGN_IN" as const, at: ago(60_000) },
      { ending: "ANSWER" as const, at: ago(2 * 3_600_000) },
      { ending: "CANT" as const, at: ago(60_000) },
      { ending: "READY" as const, at: null },
    ];
    expect(countSince(since, 3, forms, [ago(60_000), ago(1e8)])).toEqual({ matches: 3, filled: 2, needsYou: 1, failed: 1 });
  });
});

describe("sinceItems", () => {
  it("says only what changed, each with its link", () => {
    expect(sinceItems({ matches: 4, filled: 1, needsYou: 0, failed: 2 })).toEqual([
      { text: "4 new jobs", href: "/jobs?tab=all" },
      { text: "1 form filled", href: "/review/batch" },
      { text: "2 didn't finish", href: "/applications?status=failed" },
    ]);
    expect(sinceItems({ matches: 1, filled: 0, needsYou: 1, failed: 0 }).map((i) => i.text)).toEqual(["1 new job", "1 needs you"]);
  });

  it("is empty when nothing changed", () => {
    expect(sinceItems({ matches: 0, filled: 0, needsYou: 0, failed: 0 })).toEqual([]);
  });
});

describe("startOfDay", () => {
  it("is midnight in the user's time zone", () => {
    expect(startOfDay(now, "America/New_York").toISOString()).toBe("2027-01-01T05:00:00.000Z");
    expect(startOfDay(new Date("2027-01-01T02:00:00Z"), "America/New_York").toISOString()).toBe("2026-12-31T05:00:00.000Z");
    expect(startOfDay(now, "UTC").toISOString()).toBe("2027-01-01T00:00:00.000Z");
  });

  it("holds across a clock change", () => {
    // The US springs forward at 07:00 UTC on 2027-03-14.
    expect(startOfDay(new Date("2027-03-14T18:00:00Z"), "America/New_York").toISOString()).toBe("2027-03-14T05:00:00.000Z");
  });
});

describe("doneTodayText", () => {
  it("lists what was done", () => {
    expect(doneTodayText({ submitted: 3, filled: 1, added: 2 })).toBe("3 submitted · 1 form filled · 2 jobs added");
    expect(doneTodayText({ submitted: 0, filled: 0, added: 0 })).toBe("");
  });
});

describe("firstWeek", () => {
  const none = { resume: false, basics: false, search: false, queued: false, reviewed: false, alerts: false };

  it("lists six steps with links", () => {
    const list = firstWeek(none)!;
    expect(list.done).toBe(0);
    expect(list.items.map((i) => i.id)).toEqual(["resume", "basics", "search", "queued", "reviewed", "alerts"]);
    expect(list.items.every((i) => i.href.startsWith("/"))).toBe(true);
  });

  it("leaves out phone alerts where this server cannot send them", () => {
    expect(firstWeek({ ...none, alerts: null })!.items).toHaveLength(5);
  });

  it("is gone when everything is done", () => {
    expect(firstWeek({ resume: true, basics: true, search: true, queued: true, reviewed: true, alerts: true })).toBeNull();
    expect(firstWeek({ resume: true, basics: true, search: true, queued: true, reviewed: true, alerts: null })).toBeNull();
  });
});
