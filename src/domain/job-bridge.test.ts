import { describe, expect, it } from "vitest";
import {
  boardTokenVariants,
  companyKey,
  detectBridgeSite,
  extractFirstUrl,
  matchPostings,
  parseBridgeLink,
  parseShare,
  titleRank,
} from "./job-bridge";
import { isBlockedSite } from "./job-posting";

describe("detectBridgeSite", () => {
  it.each([
    ["https://www.linkedin.com/jobs/view/123", "LinkedIn"],
    ["linkedin.com/jobs/view/software-engineer-at-acme-123", "LinkedIn"],
    ["https://uk.linkedin.com/jobs/view/1", "LinkedIn"],
    ["https://lnkd.in/abc123", "LinkedIn"],
    ["https://www.linkedin.com./jobs/view/1", "LinkedIn"],
    ["https://www.indeed.com/viewjob?jk=abc", "Indeed"],
    ["https://m.indeed.com/viewjob?jk=abc", "Indeed"],
  ])("%s", (url, site) => expect(detectBridgeSite(url)).toBe(site));

  it.each(["https://boards.greenhouse.io/acme/jobs/1", "https://notlinkedin.com/x", "https://linkedin.com.evil.example/x", "hello", ""])(
    "ignores %s",
    (url) => expect(detectBridgeSite(url)).toBeNull(),
  );

  it("blocks the shortener everywhere a URL could be opened", () => expect(isBlockedSite("lnkd.in")).toBe(true));
});

describe("link and share parsing", () => {
  it("reads a LinkedIn slug", () => {
    expect(parseBridgeLink("https://www.linkedin.com/jobs/view/software-engineer-new-grad-at-acme-123?trk=x")).toEqual({
      title: "Software Engineer New Grad",
      company: "Acme",
    });
  });
  it("reads an Indeed company path and ignores id-only links", () => {
    expect(parseBridgeLink("https://www.indeed.com/cmp/Acme-Labs/jobs/Software-Engineer-0a1b2c3d4e")).toEqual({ title: "Software Engineer", company: "Acme Labs" });
    expect(parseBridgeLink("https://www.indeed.com/viewjob?jk=abc")).toEqual({ title: "", company: "" });
    expect(parseBridgeLink("https://www.linkedin.com/jobs/view/4012345")).toEqual({ title: "", company: "" });
  });
  it("finds the first link in shared text", () => {
    expect(extractFirstUrl("Look (https://lnkd.in/ab). Also https://x.example")).toBe("https://lnkd.in/ab");
    expect(extractFirstUrl("no link")).toBeNull();
  });
  it("takes the link from text and hints from the title", () => {
    expect(parseShare({ text: "Apply https://lnkd.in/ab", title: "Acme hiring Software Engineer in Raleigh, NC | LinkedIn" })).toEqual({
      url: "https://lnkd.in/ab",
      company: "Acme",
      title: "Software Engineer",
    });
    expect(parseShare({ url: "https://jobs.lever.co/acme/1", title: "anything" })).toEqual({ url: "https://jobs.lever.co/acme/1", company: "", title: "" });
  });
});

describe("company names", () => {
  it("drops legal suffixes and punctuation", () => {
    expect(companyKey("Acme Technologies, Inc.")).toBe("acme");
    expect(companyKey("Acme L.L.C.")).toBe("acme");
    expect(companyKey("Scale AI")).toBe(companyKey("scaleai"));
    expect(companyKey("The Company")).toBe("the");
  });
  it("offers at most three tokens", () => {
    expect(boardTokenVariants("Blue Sky Technologies Inc")).toEqual(["bluesky", "blue-sky", "blueskytechnologiesinc"]);
    expect(boardTokenVariants("Acme")).toEqual(["acme", "acmehq"]);
    expect(boardTokenVariants("!!!")).toEqual([]);
  });
});

describe("titleRank", () => {
  it.each([
    ["Software Engineer", "Software Engineer", 3],
    ["Software Engineer New Grad", "Software Engineer, New Grad (2027)", 3],
    ["Software Engineer New Grad", "Software Engineer - University Graduate", 3],
    ["Software Engineer Early Career", "Software Engineer, New Grad", 3],
    ["Software Engineer", "Software Engineer I", 2],
    ["Software Engineer", "Software Engineer, Payments", 2],
    ["Software Engineer Backend Payments Platform", "Software Engineer, Payments Platform", 1],
    ["Software Engineer", "Senior Software Engineer", 0],
    ["Senior Software Engineer", "Software Engineer", 0],
    ["Software Engineer I", "Software Engineer II", 0],
    ["Software Engineer", "Software Engineer II", 0],
    ["Software Engineer", "Software Engineer Intern", 0],
    ["Software Engineer New Grad 2027", "Software Engineer New Grad 2026", 0],
    ["Software Engineer", "Product Designer", 0],
  ])("%s vs %s", (wanted, posted, rank) => expect(titleRank(wanted, posted)).toBe(rank));
});

describe("matchPostings", () => {
  const p = (title: string, location = "") => ({ title, location, url: `https://x.example/${title}-${location}` });
  const q = (title: string, location = "") => ({ company: "Acme", title, location });

  it("returns the one clear match", () => {
    expect(matchPostings(q("Software Engineer"), [p("Software Engineer, Payments"), p("Software Engineer")])).toEqual([p("Software Engineer")]);
  });
  it("lists ties", () => {
    expect(matchPostings(q("Software Engineer"), [p("Software Engineer, Ads"), p("Software Engineer, Payments")])).toHaveLength(2);
  });
  it("uses the location to choose", () => {
    const all = [p("Software Engineer", "Austin, TX"), p("Software Engineer", "Raleigh, NC")];
    expect(matchPostings(q("Software Engineer", "Raleigh, NC"), all)).toEqual([all[1]]);
    expect(matchPostings(q("Software Engineer"), all)).toHaveLength(2);
  });
  it("returns nothing when no title fits", () => expect(matchPostings(q("Software Engineer"), [p("Recruiter")])).toEqual([]));
});
