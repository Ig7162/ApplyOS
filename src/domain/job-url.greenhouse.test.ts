import { describe, expect, it } from "vitest";
import { normalizeJobUrl } from "./job-url";

describe("normalizeJobUrl: Greenhouse", () => {
  it("detects the provider on boards and job-boards hosts", () => {
    for (const host of ["boards.greenhouse.io", "job-boards.greenhouse.io"]) {
      const r = normalizeJobUrl(`https://${host}/acme/jobs/123`);
      expect(r.ok && r.ats).toBe("greenhouse");
    }
  });
  it("keeps gh_jid (the job id on embedded boards) but drops gh_src and utm params", () => {
    const r = normalizeJobUrl("https://careers.acme.com/open-roles?gh_jid=4567&gh_src=abc&utm_source=x");
    expect(r).toMatchObject({ ok: true, normalized: "careers.acme.com/open-roles?gh_jid=4567" });
  });
  it("treats the same posting with different tracking as one key", () => {
    const a = normalizeJobUrl("https://boards.greenhouse.io/acme/jobs/123?gh_src=a");
    const b = normalizeJobUrl("https://BOARDS.greenhouse.io/acme/jobs/123/#apply");
    expect(a.ok && b.ok && a.normalized === b.normalized).toBe(true);
  });
});
