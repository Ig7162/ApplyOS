import { describe, expect, it } from "vitest";
import { normalizeJobUrl } from "./job-url";

describe("normalizeJobUrl: Ashby", () => {
  it("detects Ashby and keeps the job id in the path", () => {
    const r = normalizeJobUrl("https://jobs.ashbyhq.com/acme/8f1e2d3c-1111-2222-3333-444455556666");
    expect(r).toMatchObject({ ok: true, ats: "ashby", normalized: "jobs.ashbyhq.com/acme/8f1e2d3c-1111-2222-3333-444455556666" });
  });
  it("strips trailing slashes and utm params only", () => {
    const r = normalizeJobUrl("https://jobs.ashbyhq.com/acme/abc/?utm_campaign=z&embed=js");
    expect(r).toMatchObject({ ok: true, normalized: "jobs.ashbyhq.com/acme/abc?embed=js" });
  });
});
