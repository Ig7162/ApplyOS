import { describe, expect, it } from "vitest";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { buildRequest, isAggregatorHost, parseJob, planQueries, theirStackLine, usageMonth } from "./theirstack";

const criteria = (over: Partial<typeof DEFAULT_JOB_CRITERIA> = {}) => ({ ...DEFAULT_JOB_CRITERIA, ...over });
const since = new Date("2027-01-01T12:00:00Z");

describe("planQueries", () => {
  it("asks for nothing without a saved search", () => {
    expect(planQueries([])).toEqual([]);
  });

  it("asks for North Carolina and for remote as two searches", () => {
    const [local, remote, ...rest] = planQueries([criteria()]);
    expect(rest).toEqual([]);
    expect(local).toMatchObject({ kind: "local", body: { job_country_code_or: ["US"], job_location_or: [{ id: 4482348 }] } });
    expect(local?.body.workplace_types_or).toBeUndefined();
    expect(remote).toMatchObject({ kind: "remote", body: { job_country_code_or: ["US"], workplace_types_or: ["remote"] } });
    expect(remote?.body.job_location_or).toBeUndefined();
  });

  it("filters titles, excluded words, level and requires a company link", () => {
    const [q] = planQueries([criteria({ titleKeywords: ["software engineer", "a,b"], requireAnyOf: ["engineer", "c++"], excludeWords: ["senior"] })]);
    expect(q?.body.job_title_or).toEqual(["software engineer", "a b"]);
    expect(q?.body.job_title_pattern_and).toEqual(["(?<![a-z0-9+#])(?:engineer|c\\+\\+)(?![a-z0-9+#])"]);
    expect(q?.body.job_title_not).toEqual(["senior", "intern", "internship"]);
    expect(q?.body.job_seniority_or).toEqual(["junior", "mid_level"]);
    expect(q?.body.property_exists_and).toEqual(["final_url"]);
    expect(q?.body.posted_at_max_age_days).toBe(3);
  });

  it("refuses postings that ask for many years, judged only beside the word experience", () => {
    const [q] = planQueries([criteria({ maxYears: 1 })]);
    const pattern = q?.body.job_description_pattern_not?.[0] ?? "";
    const re = new RegExp(pattern.replace("(?i)", ""), "i");
    expect(re.test("5+ years of professional software experience")).toBe(true);
    expect(re.test("10 years experience")).toBe(true);
    expect(re.test("1-2 years of experience")).toBe(false);
    expect(re.test("founded 15 years ago")).toBe(false);
  });

  it("drops the location search when remote only is wanted nowhere, and the remote one when it is excluded", () => {
    expect(planQueries([criteria({ includeRemote: false })]).map((q) => q.kind)).toEqual(["local"]);
    expect(planQueries([criteria({ states: [] })]).map((q) => q.kind)).toEqual(["all"]);
    const [other] = planQueries([criteria({ states: ["VA"], includeRemote: false })]);
    expect(other?.body.job_location_or).toBeUndefined();
    expect(other?.body.job_location_pattern_or).toEqual(["virginia", ",\\s*va\\b"]);
  });

  it("combines several users' searches, excluding only what all of them exclude", () => {
    const [q] = planQueries([criteria({ titleKeywords: ["developer"], excludeWords: ["senior", "lead"] }), criteria({ titleKeywords: ["engineer"], requireAnyOf: [], excludeWords: ["senior"], maxYears: 4 })]);
    expect(q?.body.job_title_or).toEqual(["developer", "engineer"]);
    expect(q?.body.job_title_not).toEqual(["senior", "intern", "internship"]);
    expect(q?.body.job_title_pattern_and).toBeUndefined();
  });

  it("asks for the newest first, with the date, the ids already paid for and the page size", () => {
    const [q] = planQueries([criteria()]);
    const body = buildRequest(q!, { since, excludeIds: [1, 2], limit: 7 });
    expect(body).toMatchObject({ discovered_at_gte: "2027-01-01T12:00:00Z", job_id_not: [1, 2], limit: 7, page: 0, include_total_results: false, order_by: [{ field: "discovered_at", desc: true }] });
    expect(buildRequest(q!, { since, excludeIds: [], limit: 1 }).job_id_not).toBeUndefined();
  });
});

const job = (over: Record<string, unknown> = {}) => ({
  id: 11, job_title: "Software Engineer", final_url: "https://jobs.lever.co/acme/1/apply?utm_source=x", url: "https://www.linkedin.com/jobs/view/1",
  source_url: "https://www.indeed.com/viewjob?jk=1", company: "Acme", company_object: { name: "Acme Inc", linkedin_url: "https://linkedin.com/company/acme" },
  short_location: "Raleigh, NC", remote: false, country_code: "US", date_posted: "2027-01-01", discovered_at: "2027-01-01T13:00:00",
  description: "New grad role. No visa sponsorship. We use TypeScript. 1+ years of experience.", ...over,
});

describe("parseJob", () => {
  it("takes only the company's own link", () => {
    const row = parseJob(job());
    expect(row).toMatchObject({
      company: "Acme Inc", title: "Software Engineer", location: "Raleigh, NC", country: "US", remote: false,
      url: "https://jobs.lever.co/acme/1", urlNormalized: "jobs.lever.co/acme/1", minYears: 1,
      signals: { noSponsorship: true, entryLevel: true, tech: ["TypeScript"] },
    });
    expect(row?.postedAt?.toISOString()).toBe("2027-01-01T00:00:00.000Z");
    expect(JSON.stringify(row)).not.toMatch(/linkedin|indeed/i);
  });

  it("drops a role whose only link is an aggregator, whatever else it offers", () => {
    for (const final_url of [null, "", "not a url", "https://www.linkedin.com/jobs/view/2", "https://www.indeed.com/viewjob?jk=2", "https://www.glassdoor.com/job-listing/x", "https://www.ziprecruiter.com/jobs/x", "https://simplify.jobs/p/1", "https://www.dice.com/job/1", "http://localhost/x"]) {
      expect(parseJob(job({ final_url })), String(final_url)).toBeNull();
    }
  });

  it("drops closed and malformed rows", () => {
    expect(parseJob(job({ closed_at: "2027-01-01T00:00:00Z" }))).toBeNull();
    expect(parseJob(job({ job_title: "" }))).toBeNull();
    expect(parseJob({ nonsense: true })).toBeNull();
  });

  it("falls back to the listed locations", () => {
    expect(parseJob(job({ short_location: null, country_code: null, locations: [{ display_name: "Cary, North Carolina, United States", country_code: "US" }] })))
      .toMatchObject({ location: "Cary, North Carolina, United States", country: "US" });
  });
});

describe("helpers", () => {
  it("knows aggregators", () => {
    expect(isAggregatorHost("uk.indeed.com")).toBe(true);
    expect(isAggregatorHost("WWW.Glassdoor.co.uk")).toBe(true);
    expect(isAggregatorHost("boards.greenhouse.io")).toBe(false);
    expect(isAggregatorHost("careers.monsterenergy.com")).toBe(false);
  });
  it("says its state without a key or a code", () => {
    const base = { enabled: true, used: 34, cap: 310, usedToday: 3, dailyCap: 10, errorCode: null };
    expect(theirStackLine({ ...base, enabled: false })).toBe("Off. It needs a key on the server.");
    expect(theirStackLine(base)).toBe("On. 34 of 310 credits used this month, 3 of 10 today.");
    expect(theirStackLine({ ...base, used: 310 })).toMatch(/^Paused until next month/);
    expect(theirStackLine({ ...base, usedToday: 10 })).toBe("Paused until midnight UTC. 34 of 310 credits used this month, 10 of 10 today.");
    expect(theirStackLine({ ...base, errorCode: "UNAUTHORIZED" })).toContain("refused the key");
    expect(theirStackLine({ ...base, errorCode: "TIMEOUT" })).not.toContain("TIMEOUT");
  });
  it("names months in UTC", () => {
    expect(usageMonth(new Date("2027-01-31T23:30:00-05:00"))).toBe("2027-02");
  });
});
