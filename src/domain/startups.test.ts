import { describe, expect, it } from "vitest";
import { parseYcCompanies, shortBatch, startupTag, startupTokens } from "./startups";

const row = (over: Record<string, unknown> = {}) => ({
  name: "Acme", slug: "acme", website: "https://www.acme.dev/x", all_locations: "San Francisco, CA, USA", team_size: 12,
  industries: ["B2B"], regions: ["United States of America"], batch: "Winter 2024", stage: "Early", status: "Active",
  isHiring: true, launched_at: 1700000000, ...over,
});

describe("parseYcCompanies", () => {
  it("keeps active hiring companies and skips bad rows", () => {
    const out = parseYcCompanies([
      row(),
      row({ slug: "quiet", isHiring: false }),
      row({ slug: "gone", status: "Inactive" }),
      row({ slug: "listed", status: "Public" }),
      row({ slug: "../evil" }),
      row({ slug: "noname", name: "" }),
      null,
      "junk",
    ]);
    expect(out).toEqual([expect.objectContaining({ slug: "acme", batch: "W24", websiteHost: "acme.dev", teamSize: 12, priority: 1 })]);
  });

  it("puts North Carolina first and non-US last", () => {
    const out = parseYcCompanies([
      row({ slug: "nc", all_locations: "Raleigh, NC, USA" }),
      row({ slug: "uk", all_locations: "London, England, United Kingdom", regions: ["Europe"] }),
    ])!;
    expect(out.map((c) => c.priority)).toEqual([0, 2]);
  });

  it("returns null for a body that is not a list", () => {
    expect(parseYcCompanies({ companies: [] })).toBeNull();
  });
});

describe("tags and tokens", () => {
  it("shortens batches", () => {
    expect(["Summer 2023", "Spring 2025", "Fall 2025", "Unspecified", null].map(shortBatch)).toEqual(["S23", "X25", "F25", null, null]);
    expect(startupTag({ batch: "W24" })).toBe("Startup · W24");
    expect(startupTag({ batch: null })).toBe("Startup");
  });

  it("tries the website name first and drops the list's numbering", () => {
    expect(startupTokens({ name: "Acme Robotics", slug: "acme-robotics-2", websiteHost: "jobs.getacme.com" })).toEqual(["getacme", "acmerobotics", "acme-robotics", "acmeroboticshq"]);
  });
});
