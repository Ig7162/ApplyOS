import { describe, expect, it } from "vitest";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { extractBoards } from "./feed-discovery";
import { freshnessOf, postedLabel } from "./freshness";
import { matchPosting } from "./job-match";
import { parseWatchInput } from "./watch-url";
import { WATCHLIST_SEED } from "./watchlist-seed";

const now = new Date("2026-12-22T12:00:00Z");
const ago = (mins: number) => new Date(now.getTime() - mins * 60_000);

describe("parseWatchInput", () => {
  it.each([
    ["https://boards.greenhouse.io/stripe/jobs/123?gh_src=x", "GREENHOUSE", "stripe"],
    ["https://job-boards.greenhouse.io/embed/job_app?for=reddit&token=1", "GREENHOUSE", "reddit"],
    ["boards.eu.greenhouse.io/acme", "GREENHOUSE", "acme"],
    ["https://boards-api.greenhouse.io/v1/boards/roblox/jobs?content=true", "GREENHOUSE", "roblox"],
    ["https://jobs.lever.co/palantir/abc-123/apply", "LEVER", "palantir"],
    ["https://api.lever.co/v0/postings/plaid?mode=json", "LEVER", "plaid"],
    ["jobs.ashbyhq.com/notion/1234", "ASHBY", "notion"],
    ["https://api.ashbyhq.com/posting-api/job-board/ramp", "ASHBY", "ramp"],
    ["ashby:linear", "ASHBY", "linear"],
  ])("%s", (input, ats, token) => {
    expect(parseWatchInput(input)).toEqual({ ok: true, ats, token });
  });
  it.each(["", "https://stripe.com/jobs?gh_jid=1", "https://linkedin.com/jobs/view/1", "https://acme.wd5.myworkdayjobs.com/Careers", "https://api.lever.co/other/x"])("refuses %s", (input) => {
    expect(parseWatchInput(input).ok).toBe(false);
  });
  it("has a seed list of distinct valid tokens", () => {
    expect(WATCHLIST_SEED.length).toBeGreaterThanOrEqual(55);
    expect(new Set(WATCHLIST_SEED.map((c) => `${c.ats}:${c.token}`)).size).toBe(WATCHLIST_SEED.length);
    for (const c of WATCHLIST_SEED) expect(parseWatchInput(`${c.ats.toLowerCase()}:${c.token}`).ok).toBe(true);
  });
});

describe("freshness", () => {
  it("takes the earliest reliable time", () => {
    expect(freshnessOf({ postedAt: ago(100), atsUpdatedAt: ago(5), firstSeenAt: ago(2) }, now)).toEqual({ at: ago(100), fromAts: true });
    expect(freshnessOf({ postedAt: null, atsUpdatedAt: ago(12), firstSeenAt: ago(2) }, now).at).toEqual(ago(12));
    expect(freshnessOf({ postedAt: null, atsUpdatedAt: null, firstSeenAt: ago(30) }, now)).toEqual({ at: ago(30), fromAts: false });
    // Epoch zero and far-future dates are not believed.
    expect(freshnessOf({ postedAt: new Date(0), atsUpdatedAt: ago(-600), firstSeenAt: ago(30) }, now)).toEqual({ at: ago(30), fromAts: false });
  });
  it("labels it", () => {
    expect(postedLabel({ at: ago(12), fromAts: true }, now)).toBe("posted 12 min ago");
    expect(postedLabel({ at: ago(180), fromAts: false }, now)).toBe("first seen 3 h ago");
  });
});

describe("feed filtering (default search)", () => {
  const fits = (title: string, extra: Partial<Parameters<typeof matchPosting>[0]> = {}) =>
    matchPosting({ title, location: "Raleigh, NC", country: null, remote: null, minYears: null, postedAt: now, ...extra }, DEFAULT_JOB_CRITERIA, now).ok;
  it("keeps early-career engineering titles", () => {
    for (const t of ["Software Engineer", "Software Engineer I", "New Grad Software Engineer", "Associate Software Developer", "Junior Developer", "Early Career Engineer", "Entry Level Software Engineer", "SWE I"]) {
      expect(fits(t), t).toBe(true);
    }
  });
  it("drops senior, intern, experienced and foreign roles", () => {
    for (const t of ["Senior Software Engineer", "Staff Engineer", "Principal Engineer", "Lead Developer", "Engineering Manager", "Software Engineer Intern"]) expect(fits(t), t).toBe(false);
    expect(fits("Software Engineer", { minYears: 2 })).toBe(false);
    expect(fits("Software Engineer", { location: "London, UK" })).toBe(false);
    expect(fits("Software Engineer", { location: "Remote - US", remote: true })).toBe(true);
  });
});

describe("extractBoards", () => {
  it("finds boards in a markdown/HTML list, most linked first", () => {
    const md = `| <a href="https://jobs.lever.co/acme/1">Apply</a> | [x](https://job-boards.greenhouse.io/foo/jobs/1) [y](https://job-boards.greenhouse.io/foo/jobs/2) https://example.com/z https://jobs.ashbyhq.com/bar/9?utm=1&amp;a=b`;
    expect(extractBoards(md)).toEqual([
      { ats: "GREENHOUSE", token: "foo", links: 2 },
      { ats: "LEVER", token: "acme", links: 1 },
      { ats: "ASHBY", token: "bar", links: 1 },
    ]);
  });
});
