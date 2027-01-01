import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GITHUB_LISTS, parseGithubList } from "./github-lists";
import { jobKey, parsePosted, parseSimplifyList } from "./simplify-feed";

const NOW = new Date("2027-01-01T12:00:00Z");
const fixture = (name: string) => readFileSync(new URL(`./fixtures/github-lists/${name}.md`, import.meta.url), "utf8");

describe("the lists that are read", () => {
  it("uses fixed raw.githubusercontent.com addresses, and not the redirect-only list", () => {
    expect(GITHUB_LISTS.map((l) => [l.key, l.url])).toEqual([
      ["speedyapply", "https://raw.githubusercontent.com/speedyapply/2027-SWE-College-Jobs/main/NEW_GRAD_USA.md"],
      ["zapplyjobs", "https://raw.githubusercontent.com/zapplyjobs/New-Grad-Software-Engineering-Positions/main/README.md"],
    ]);
  });

  it("reads speedyapply: Position / Posting / Age columns, with and without Salary", () => {
    const { rows, seen } = parseGithubList(fixture("speedyapply"), NOW);
    expect(seen).toBe(5);
    expect(rows.map((r) => [r.company, r.urlNormalized])).toEqual([
      ["Amazon", "www.amazon.jobs/jobs/10640257/apply"],
      ["Amazon", "www.amazon.jobs/jobs/10637561/apply"],
      ["IMC Trading", "job-boards.eu.greenhouse.io/imc/jobs/5039502101"],
      ["OmegaHires", "omegahires.applytojob.com/apply/zAHabdAKYI/Junior-Java-Developer"],
      ["Accenture", "accenture.wd103.myworkdayjobs.com/accenturecareers/job/VA---Reston/Java-Backend-Developer-6686013_15071838"],
    ]);
    expect(rows[4]).toMatchObject({ location: "Reston, VA +1", postedAt: new Date("2026-12-31T12:00:00Z") });
  });

  it("reads zapplyjobs: tables inside <details>, tracking removed, its three date styles", () => {
    const { rows } = parseGithubList(fixture("zapplyjobs"), NOW);
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => !r.url.includes("utm_") && !r.noSponsorship)).toBe(true);
    expect(rows[0]).toMatchObject({ company: "OmegaHires", postedAt: new Date("2026-12-31T16:00:00Z") });
    expect(rows[3]).toMatchObject({ company: "Smartsheet", location: "-REMOTE, USA-", postedAt: new Date("2026-11-02T12:00:00Z") });
  });

  it("finds nothing usable in a list that only has redirect links", () => {
    const list = parseGithubList(fixture("vanshb03"), NOW);
    expect(list.seen).toBe(5);
    expect(list.rows).toEqual([]);
  });

  it("never takes aggregator, redirect, LinkedIn or Indeed links", () => {
    const row = (url: string) => `| **A** | Software Engineer | Raleigh, NC | 1d |  | [Apply](${url}) |`;
    const text = ["| Company | Role | Location | Posted | Visa | **Apply** |", "|---|---|---|---|---|---|",
      ...["https://go.vansh.nyc/x", "https://app.zapply.jobs/j/1", "https://www.speedyapply.com/j/1", "https://simplify.jobs/p/1",
        "https://www.linkedin.com/jobs/view/1", "https://www.indeed.com/viewjob?jk=1", "https://bit.ly/abc", "https://www.ziprecruiter.com/j/1",
        "https://jobright.ai/jobs/1", "https://softwarejobs.dev/j/1"].map(row)].join("\n");
    expect(parseGithubList(text, NOW).rows).toEqual([]);
    expect(parseSimplifyList(text, NOW).rows).toEqual([]);
  });

  it("skips internships and co-ops", () => {
    const row = (id: number, title: string) => `| A | ${title} | Raleigh, NC | 1d | [Apply](https://jobs.lever.co/a/${id}) |`;
    const text = ["| Company | Role | Location | Posted | Apply |", "|---|---|---|---|---|", row(1, "Software Intern"), row(2, "Internship - Software"), row(3, "Software Co-op"), row(4, "Internal Tools Engineer")].join("\n");
    expect(parseGithubList(text, NOW).rows.map((r) => r.title)).toEqual(["Internal Tools Engineer"]);
  });

  it("knows one job under the different addresses the lists use", () => {
    const same = (a: string, b: string) => expect(jobKey(a)).toBe(jobKey(b));
    same("www.amazon.jobs/jobs/10636036/apply", "www.amazon.jobs/en/jobs/10636036/software-development-engineer");
    same("x.wd5.myworkdayjobs.com/careers_gm/job/A/B_1", "x.wd5.myworkdayjobs.com/en-US/Careers_GM/job/A/B_1");
    same("jobs.ashbyhq.com/hedge/abc", "jobs.ashbyhq.com/hedge/abc?embed=true");
    same("apply.workable.com/serko/j/2BD3", "apply.workable.com/serko/j/2BD3/apply");
    expect(jobKey("careers.acme.com/jobs?gh_jid=1")).not.toBe(jobKey("careers.acme.com/jobs?gh_jid=2"));
  });

  it("reads an ISO date and 'First seen' ages, and no future date", () => {
    expect(parsePosted("First seen 2w", NOW)).toEqual(new Date("2026-12-18T12:00:00Z"));
    expect(parsePosted("2027-03-01", NOW)).toBeNull();
  });
});
