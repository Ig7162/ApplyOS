import { describe, expect, it } from "vitest";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { bestScoreFit, foundBy, scoreFit, type FitProfile } from "./job-match";

const nc = { ...DEFAULT_JOB_CRITERIA, titleKeywords: ["software engineer"], requireAnyOf: [], cities: ["Raleigh"], states: ["NC"] };
const ca = { ...DEFAULT_JOB_CRITERIA, titleKeywords: ["data"], requireAnyOf: [], cities: ["Austin"], states: ["TX"] };
const posting = { title: "Data Analyst", location: "Austin, TX", country: "US", remote: false, minYears: 0, signals: null };
const profile: FitProfile = { experienceMonths: 0, skills: [], needsSponsorship: false, willingToRelocate: false };

describe("several searches", () => {
  it("names the searches a posting fits", () => {
    const now = new Date();
    const searches = [{ name: "NC", criteria: nc }, { name: "TX data", criteria: ca }];
    expect(foundBy({ ...posting, postedAt: null }, searches, now)).toEqual(["TX data"]);
  });

  it("scores against the search that found it", () => {
    expect(bestScoreFit(posting, [nc, ca], profile)).toEqual(scoreFit(posting, ca, profile));
    expect(bestScoreFit(posting, nc, profile)).toEqual(scoreFit(posting, nc, profile));
  });
});
