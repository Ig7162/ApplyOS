import { describe, expect, it } from "vitest";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { buildSearchLinks } from "./job-search-links";

describe("buildSearchLinks", () => {
  it("builds LinkedIn and Indeed links for each city and remote, and only to those sites", () => {
    const links = buildSearchLinks(DEFAULT_JOB_CRITERIA);
    expect(links).toHaveLength((DEFAULT_JOB_CRITERIA.cities.length + 1) * 2);
    for (const l of links) expect(["www.linkedin.com", "www.indeed.com"]).toContain(new URL(l.url).hostname);
    const raleigh = links.find((l) => l.site === "LinkedIn" && l.label === "Raleigh");
    expect(new URL(raleigh!.url).searchParams.get("location")).toBe("Raleigh, NC");
    expect(new URL(raleigh!.url).searchParams.get("keywords")).toContain('"software engineer" OR "new grad"');
  });
  it("leaves remote out when the user does not want it", () => {
    const links = buildSearchLinks({ ...DEFAULT_JOB_CRITERIA, includeRemote: false });
    expect(links.some((l) => l.label.startsWith("Remote"))).toBe(false);
  });
});
