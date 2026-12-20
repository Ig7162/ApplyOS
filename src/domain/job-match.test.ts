import { describe, expect, it } from "vitest";
import { DEFAULT_JOB_CRITERIA, type JobCriteria } from "@/db/types";
import { matchPosting, type PostingForMatch } from "./job-match";

const now = new Date("2026-12-20T12:00:00Z");
const post = (over: Partial<PostingForMatch> = {}): PostingForMatch => ({
  title: "Software Engineer, New Grad", location: "Raleigh, NC", country: null, remote: null, minYears: null, postedAt: null, ...over,
});
const c = (over: Partial<JobCriteria> = {}): JobCriteria => ({ ...DEFAULT_JOB_CRITERIA, ...over });
const reason = (p: PostingForMatch, crit = c()) => {
  const r = matchPosting(p, crit, now);
  return r.ok ? "OK" : r.reason;
};

describe("matchPosting", () => {
  it("accepts entry-level engineering roles", () => {
    expect(reason(post())).toBe("OK");
    expect(reason(post({ title: "Junior Software Developer" }))).toBe("OK");
    expect(reason(post({ title: "Associate Software Engineer" }))).toBe("OK");
    expect(reason(post({ title: "Software Engineer" }))).toBe("OK");
  });
  it("accepts the common entry-level engineering titles", () => {
    for (const title of [
      "Full Stack Engineer", "Backend Engineer", "Frontend Engineer", "Software Development Engineer", "Web Developer", "Salesforce Developer",
      "Programmer Analyst", "Applications Developer", "Application Engineer", "Systems Engineer", "Platform Engineer", "Cloud Engineer", "Data Engineer",
      "Engineer I", "Developer I", "Entry-Level Developer", "Software Quality Engineer", "Site Reliability Engineer",
      "DevOps Engineer", "Security Engineer", "Software Engineer I",
    ]) {
      expect(reason(post({ title })), title).toBe("OK");
    }
  });
  it("rejects non-software engineering disciplines and non-engineering functions", () => {
    for (const title of [
      "Mechanical Engineer", "Electrical Engineer", "Civil Engineer", "Chemical Engineer", "Biomedical Engineer", "Industrial Engineer", "Aerospace Engineer",
      "Structural Engineer", "Hardware Engineer", "Firmware Engineer", "Sales Engineer", "Solutions Engineer", "Field Engineer", "Account Executive",
      "Technical Recruiter", "Engineering Technician", "Engineering Manager", "Technical Lead, Payments", "Software Engineer Intern", "Senior Software Engineer",
      "Software Engineer III", "Staff Engineer", "Principal Engineer", "IT Support Specialist", "Member of Technical Staff", "Staff Machine Learning Engineer", "Staff Mobile Engineer",
    ]) {
      expect(reason(post({ title })), title).not.toBe("OK");
    }
  });
  it("keeps 'associate' to engineering roles", () => {
    expect(reason(post({ title: "Associate Product Manager" }))).toBe("TITLE");
    expect(reason(post({ title: "Sales Associate" }))).toBe("TITLE");
  });
  it("drops senior and levelled titles", () => {
    for (const title of ["Senior Software Engineer", "Sr. Software Engineer", "Staff Software Engineer", "Software Engineer II", "Software Engineer III", "Software Engineering Manager", "Software Engineer Intern", "Principal Software Engineer", "Lead Software Engineer"]) {
      expect(reason(post({ title })), title).not.toBe("OK");
    }
  });
  it("does not trip on look-alike words", () => {
    expect(reason(post({ title: "Software Engineer, Israel Payments" }))).toBe("OK");
    expect(reason(post({ title: "Software Engineer - Leadership Platform" }))).toBe("OK");
  });
  it("applies the experience limit", () => {
    expect(reason(post({ minYears: 2 }))).toBe("YEARS");
    expect(reason(post({ minYears: 1 }))).toBe("OK");
    expect(reason(post({ minYears: 0 }))).toBe("OK");
    expect(reason(post({ minYears: 3 }), c({ maxYears: 3 }))).toBe("OK");
  });
  it("applies location rules", () => {
    expect(reason(post({ location: "London, UK" }))).toBe("LOCATION");
    expect(reason(post({ location: "London, UK" }), c({ usOnly: false }))).toBe("OK");
    expect(reason(post({ location: "Remote - US" }), c({ includeRemote: false }))).toBe("LOCATION");
    expect(reason(post({ location: "Austin, TX" }))).toBe("OK");
  });
  it("ranks NC above remote above elsewhere, and early-career titles higher", () => {
    const score = (p: PostingForMatch) => {
      const r = matchPosting(p, c(), now);
      return r.ok ? r.score : -1;
    };
    const nc = score(post({ location: "Raleigh, NC" }));
    const durham = score(post({ location: "Durham, NC" }));
    const remote = score(post({ location: "Remote - US" }));
    const tx = score(post({ location: "Austin, TX" }));
    expect(nc).toBeGreaterThan(durham);
    expect(durham).toBeGreaterThan(remote);
    expect(remote).toBeGreaterThan(tx);
    expect(score(post({ title: "Software Engineer, New Grad", location: "Austin, TX" }))).toBeGreaterThan(score(post({ title: "Software Engineer", location: "Austin, TX" })));
    expect(score(post({ location: "Raleigh, NC", postedAt: new Date("2026-12-15T00:00:00Z") }))).toBeGreaterThan(nc);
    expect(nc).toBeLessThanOrEqual(100);
  });
});
