import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { firstWeek } from "@/domain/today";
import { DoneForToday, FirstWeekList, SinceLine } from "./today-notes";

vi.mock("@/app/review/today-actions", () => ({ dismissChecklistAction: "" }));

describe("Today's notes", () => {
  it("shows the news as links, and nothing when nothing changed", () => {
    const out = renderToStaticMarkup(createElement(SinceLine, { items: [{ text: "2 new jobs", href: "/jobs?tab=all" }] }));
    expect(out).toContain("Since you were gone");
    expect(out).toContain('href="/jobs?tab=all"');
    expect(renderToStaticMarkup(createElement(SinceLine, { items: [] }))).toBe("");
  });

  it("says what was done today, with no filled button", () => {
    const out = renderToStaticMarkup(createElement(DoneForToday, { done: { submitted: 2, filled: 0, added: 0 }, running: 1 }));
    expect(out).toContain("done for today");
    expect(out).toContain("Today: 2 submitted");
    expect(out).toContain("1 still being filled.");
    expect(out).not.toContain("bg-primary");
  });

  it("links what is left of the first week and can be hidden", () => {
    const list = firstWeek({ resume: true, basics: false, search: false, queued: false, reviewed: false, alerts: false })!;
    const out = renderToStaticMarkup(createElement(FirstWeekList, { list }));
    expect(out).toContain("1 of 6");
    expect(out).toContain('href="/jobs"');
    expect(out).toContain("Hide this list");
    expect(out).not.toContain("bg-primary");
  });
});
