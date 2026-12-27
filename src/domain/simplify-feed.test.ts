import { describe, expect, it } from "vitest";
import { canonicalJobLink, parsePosted, parseSimplifyList, urlVariants } from "./simplify-feed";

const now = new Date("2026-12-23T12:00:00Z");

const link = (direct: string) =>
  `<div align="center"><a href="${direct}"><img src="https://i.imgur.com/a.png" width="52" alt="Apply"></a> <a href="https://simplify.jobs/p/abc?utm_source=GHList"><img src="https://i.imgur.com/b.png" alt="Simplify"></a></div>`;
const tr = (...cells: string[]) => `<tr>\n${cells.map((c) => `<td>${c}</td>`).join("\n")}\n</tr>`;
const company = (name: string) => `<strong><a href="https://simplify.jobs/c/${name}">${name}</a></strong>`;

const HTML = `## Software
<table style="width: 100%;">
<thead><tr><th style="a">Company</th><th>Role</th><th>Location</th><th>Application</th><th>Age</th></tr></thead>
<tbody>
${tr(company("🔥 Acme"), "Software Engineer New Grad 🇺🇸", "<details><summary><strong>3 locations</strong></summary>Raleigh, NC</br>NYC</br>SF</details>", link("https://jobs.lever.co/acme/1234/apply?utm_source=Simplify&ref=Simplify"), "0d")}
${tr("↳", "Data Engineer 🛂", "Remote in USA", link("https://job-boards.greenhouse.io/acme/jobs/55?utm_source=Simplify"), "2d")}
${tr(company("Shut"), "Engineer", "Cary, NC", "🔒", "1mo")}
${tr("↳", "Junior Developer", "Austin, TX</br>Dallas, TX", link("https://jobs.ashbyhq.com/shut/9/application"), "1mo")}
${tr(company("OnlySimplify"), "Engineer", "NYC", link("https://simplify.jobs/p/zzz"), "1d")}
${tr(company("Social"), "Engineer", "NYC", link("https://www.linkedin.com/jobs/view/1"), "1d")}
${tr(company("Board"), "Engineer", "NYC", link("https://www.indeed.com/viewjob?jk=1"), "1d")}
${tr(company("Local"), "Engineer", "NYC", link("http://localhost/jobs/1"), "1d")}
<tr>
</tr>
</tbody>
</table>`;

const MARKDOWN = `
| Company | Role | Location | Application/Link | Date Posted |
| --- | --- | --- | :---: | :---: |
| **[Globex](https://simplify.jobs/c/Globex)** | Software Engineer | Durham, NC<br>Remote | [![Apply](https://i.imgur.com/a.png)](https://globex.com/careers?gh_jid=7&ref=Simplify) [Simplify](https://simplify.jobs/p/1) | Dec 22 |
| ↳ | QA Engineer | Durham, NC | 🔒 | Dec 01 |
| ↳ | SRE 🛂 | Durham, NC | <a href="https://globex.wd1.myworkdayjobs.com/en-US/ext/job/x_R1">Apply</a> | Jan 05 |
`;

describe("parseSimplifyList", () => {
  it("reads HTML tables: ↳ rows, closed rows, several locations, flags and only direct links", () => {
    const { rows, seen, skipped } = parseSimplifyList(HTML, now);
    expect(seen).toBe(8);
    expect(skipped).toBe(4);
    expect(rows.map((r) => [r.company, r.title, r.location, r.urlNormalized])).toEqual([
      ["Acme", "Software Engineer New Grad", "Raleigh, NC; New York, NY; San Francisco, CA", "jobs.lever.co/acme/1234"],
      ["Acme", "Data Engineer", "Remote in USA", "job-boards.greenhouse.io/acme/jobs/55"],
      ["Shut", "Junior Developer", "Austin, TX; Dallas, TX", "jobs.ashbyhq.com/shut/9"],
    ]);
    expect(rows.map((r) => [r.noSponsorship, r.usCitizenOnly])).toEqual([[true, true], [true, false], [false, false]]);
    expect(rows[1]?.postedAt?.toISOString()).toBe("2026-12-21T12:00:00.000Z");
  });

  it("reads markdown tables", () => {
    const { rows } = parseSimplifyList(MARKDOWN, now);
    expect(rows.map((r) => [r.company, r.title, r.location, r.url])).toEqual([
      ["Globex", "Software Engineer", "Durham, NC; Remote", "https://globex.com/careers?gh_jid=7"],
      ["Globex", "SRE", "Durham, NC", "https://globex.wd1.myworkdayjobs.com/ext/job/x_R1"],
    ]);
    expect(rows[0]?.postedAt?.toISOString()).toBe("2026-12-22T12:00:00.000Z");
    // A month ahead of today was last year.
    expect(rows[1]?.postedAt?.getUTCFullYear()).toBe(2026);
  });

  it("finds nothing in a page without such tables", () => {
    expect(parseSimplifyList("# hello", now)).toEqual({ rows: [], seen: 0, skipped: 0 });
  });
});

describe("links", () => {
  it("never returns simplify, LinkedIn or Indeed", () => {
    for (const url of ["https://simplify.jobs/p/1", "https://www.linkedin.com/jobs/1", "https://lnkd.in/x", "https://indeed.com/x"]) expect(canonicalJobLink(url)).toBeNull();
  });

  it("knows the other spellings of a role", () => {
    expect(urlVariants("jobs.lever.co/acme/1")).toContain("jobs.lever.co/acme/1/apply");
    expect(urlVariants("job-boards.greenhouse.io/acme/jobs/5")).toContain("boards.greenhouse.io/acme/jobs/5");
    expect(parsePosted("soon", now)).toBeNull();
  });
});
