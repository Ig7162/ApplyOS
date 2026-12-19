import { describe, expect, it } from "vitest";
import { normalizeJobUrl } from "./job-url";

describe("normalizeJobUrl: generic rules", () => {
  it("lowercases the host, drops default ports and fragments, sorts query params", () => {
    const r = normalizeJobUrl("https://Jobs.Example.com:443/Role/42/?b=2&a=1#section");
    expect(r).toMatchObject({ ok: true, normalized: "jobs.example.com/Role/42?a=1&b=2", ats: null });
    expect(r.ok && r.url).toBe("https://jobs.example.com/Role/42/?b=2&a=1");
  });
  it("accepts http and https only", () => {
    for (const bad of ["ftp://example.com/x", "javascript:alert(1)", "file:///etc/passwd", "not a url", ""]) {
      expect(normalizeJobUrl(bad).ok).toBe(false);
    }
  });
  it("rejects embedded credentials", () => {
    expect(normalizeJobUrl("https://user:pass@example.com/job").ok).toBe(false);
  });
  it.each([
    "http://localhost:3000/job",
    "http://fixtures/job/basic",
    "http://127.0.0.1/job",
    "http://10.0.0.5/job",
    "http://169.254.169.254/latest/meta-data",
    "http://2130706433/job",
    "http://[::1]/job",
    "https://printer.local/job",
    "https://db.internal/job",
  ])("rejects non-public host %s", (u) => expect(normalizeJobUrl(u).ok).toBe(false));
});
