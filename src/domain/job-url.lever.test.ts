import { describe, expect, it } from "vitest";
import { normalizeJobUrl } from "./job-url";

describe("normalizeJobUrl: Lever", () => {
  it("detects Lever and keeps the posting id in the path", () => {
    const r = normalizeJobUrl("https://jobs.lever.co/acme/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab");
    expect(r).toMatchObject({ ok: true, ats: "lever", normalized: "jobs.lever.co/acme/0b1c2d3e-aaaa-bbbb-cccc-1234567890ab" });
  });
  it("drops lever-source and lever-origin but keeps the apply path", () => {
    const r = normalizeJobUrl("https://jobs.lever.co/acme/abc/apply?lever-source=LinkedIn&lever-origin=applied");
    expect(r).toMatchObject({ ok: true, normalized: "jobs.lever.co/acme/abc/apply" });
  });
});
