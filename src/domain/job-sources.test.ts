import { describe, expect, it } from "vitest";
import { isValidSourceSlug, parseSourceInput, parseWorkdaySlug, STARTER_SOURCES } from "./job-sources";

const ok = (input: string) => {
  const r = parseSourceInput(input);
  return r.ok ? `${r.source.ats}:${r.source.slug}` : "ERR";
};

describe("parseSourceInput", () => {
  it("reads careers links", () => {
    expect(ok("https://boards.greenhouse.io/stripe")).toBe("GREENHOUSE:stripe");
    expect(ok("job-boards.greenhouse.io/airbnb/jobs/12345")).toBe("GREENHOUSE:airbnb");
    expect(ok("https://boards.greenhouse.io/embed/job_board?for=vaulttec")).toBe("GREENHOUSE:vaulttec");
    expect(ok("https://jobs.lever.co/palantir/abc-123")).toBe("LEVER:palantir");
    expect(ok("https://jobs.ashbyhq.com/ramp")).toBe("ASHBY:ramp");
    expect(ok("https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite")).toBe("WORKDAY:nvidia/wd5/NVIDIAExternalCareerSite");
    expect(ok("https://redhat.wd5.myworkdayjobs.com/en-US/Jobs/job/Raleigh/Engineer_R1")).toBe("WORKDAY:redhat/wd5/Jobs");
  });
  it("reads ats:slug", () => {
    expect(ok("greenhouse:stripe")).toBe("GREENHOUSE:stripe");
    expect(ok("LEVER:palantir")).toBe("LEVER:palantir");
  });
  it("refuses anything else, including other hosts and path tricks", () => {
    for (const bad of ["", "https://example.com/stripe", "https://evil.com/boards.greenhouse.io/stripe", "https://boards.greenhouse.io/", "greenhouse:../etc", "greenhouse:a/b", "http://localhost:3000", "https://x.wd5.myworkdayjobs.com/", "https://boards.greenhouse.io.evil.com/stripe", "https://a.b.wd5.myworkdayjobs.com/Site"]) {
      expect(ok(bad), bad).toBe("ERR");
    }
  });
});

describe("source slugs", () => {
  it("validates workday slugs", () => {
    expect(parseWorkdaySlug("nvidia/wd5/Site_1")).toEqual({ tenant: "nvidia", wd: 5, site: "Site_1" });
    expect(parseWorkdaySlug("nvidia/wd0/Site")).toBeNull();
    expect(parseWorkdaySlug("nvidia/wd5/../x")).toBeNull();
    expect(parseWorkdaySlug("Nvidia/wd5/Site")).toBeNull();
    expect(isValidSourceSlug("GREENHOUSE", "stripe/..")).toBe(false);
  });
  it("starter list is valid and has no duplicates", () => {
    const keys = STARTER_SOURCES.map((s) => `${s.ats}:${s.slug}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const s of STARTER_SOURCES) expect(isValidSourceSlug(s.ats, s.slug), `${s.ats}:${s.slug}`).toBe(true);
  });
});
