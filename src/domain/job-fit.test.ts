import { describe, expect, it } from "vitest";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { experienceMonths, POOR_FIT_BELOW, scoreFit, type FitPosting, type FitProfile } from "./job-match";
import { extractJobSignals, extractTech } from "./job-signals";

const me: FitProfile = { experienceMonths: 7, skills: ["Java", "TypeScript", "React", "Apex", "LWC", "Playwright"], needsSponsorship: false, willingToRelocate: false };
const post = (over: Partial<FitPosting> = {}): FitPosting => ({
  title: "Software Engineer", location: "Raleigh, NC", country: null, remote: null, minYears: null, signals: null, ...over,
});
const fit = (p: Partial<FitPosting> = {}, profile: Partial<FitProfile> = {}) => scoreFit(post(p), DEFAULT_JOB_CRITERIA, { ...me, ...profile });
const texts = (r: ReturnType<typeof fit>) => r.reasons.map((x) => x.text);

describe("scoreFit", () => {
  it("rates an early-career NC role with matching skills near the top", () => {
    const signals = extractJobSignals("New grads welcome. You will write TypeScript and React.");
    const r = fit({ title: "Software Engineer, New Grad", signals });
    expect(r.score).toBeGreaterThanOrEqual(90);
    expect(r.reasons).toHaveLength(3);
  });

  it("ranks early-career titles above plain ones", () => {
    for (const title of ["Associate Software Engineer", "Junior Developer", "Software Engineer I", "Early Career Software Engineer"]) {
      expect(fit({ title }).score, title).toBeGreaterThan(fit().score);
    }
  });

  it("hides senior and levelled titles", () => {
    for (const title of ["Senior Software Engineer", "Sr. Developer", "Staff Software Engineer", "Principal Engineer", "Tech Lead", "Engineering Manager", "Software Engineer II", "Software Engineer III"]) {
      const r = fit({ title, signals: extractJobSignals("TypeScript React Java Apex") });
      expect(r.score, title).toBeLessThan(POOR_FIT_BELOW);
      expect(texts(r), title).toContain("Senior-level title");
    }
    expect(fit({ title: "Member of Technical Staff" }).score).toBeGreaterThanOrEqual(POOR_FIT_BELOW);
  });

  it("penalizes experience the user does not have, and says so first", () => {
    const two = fit({ minYears: 2 });
    expect(two.reasons[0]?.text).toBe("Requires 2+ yrs");
    expect(fit().score - two.score).toBeGreaterThanOrEqual(30);
    expect(fit({ minYears: 3 }).score).toBeLessThan(POOR_FIT_BELOW);
    expect(texts(fit({ minYears: 2 }, { experienceMonths: 30 }))).not.toContain("Requires 2+ yrs");
    expect(texts(fit({ minYears: 1 }))).toContain("Entry level");
  });

  it("follows the saved locations", () => {
    const at = (location: string, profile: Partial<FitProfile> = {}) => fit({ location }, profile).score;
    expect(at("Wilmington, NC")).toBeGreaterThan(at("Durham, NC"));
    expect(at("Durham, NC")).toBeGreaterThan(at("Remote - US"));
    expect(at("Remote - US")).toBeGreaterThan(at("Austin, TX"));
    expect(at("Austin, TX", { willingToRelocate: true })).toBeGreaterThan(at("Austin, TX"));
    expect(at("Austin, TX")).toBeGreaterThan(at("London, UK"));
  });

  it("flags no sponsorship only for a user who needs it", () => {
    const signals = extractJobSignals("We are unable to sponsor visas for this role.");
    expect(fit({ signals }, { needsSponsorship: true }).score).toBeLessThan(POOR_FIT_BELOW);
    expect(texts(fit({ signals }, { needsSponsorship: true }))).toContain("No visa sponsorship");
    expect(texts(fit({ signals }))).not.toContain("No visa sponsorship");
  });

  it("uses skill overlap only when there is posting text", () => {
    expect(fit({ signals: extractJobSignals("Java and React") }).score).toBeGreaterThan(fit().score);
    expect(fit({ signals: extractJobSignals("Rust, Golang, Kubernetes") }).score).toBeLessThan(fit().score);
  });
});

describe("extractJobSignals", () => {
  it("reads sponsorship refusals and nothing else", () => {
    for (const t of [
      "We do not offer visa sponsorship.", "Visa sponsorship is not available for this position.", "No visa sponsorship.",
      "Must be authorized to work in the US without the need for current or future sponsorship.", "We cannot sponsor at this time.",
      "The company will not provide immigration sponsorship.",
    ]) {
      expect(extractJobSignals(t).noSponsorship, t).toBe(true);
    }
    for (const t of ["Visa sponsorship is available.", "We are a proud sponsor of PyCon.", "We sponsor H-1B visas."]) {
      expect(extractJobSignals(t).noSponsorship, t).toBe(false);
    }
  });

  it("keeps look-alike technologies apart", () => {
    expect(extractTech("JavaScript and C++")).toEqual(["JavaScript", "C++"]);
    expect(extractTech("Java, C#, .NET")).toEqual(["Java", "C#", ".NET"]);
    expect(extractTech("We go above and beyond")).toEqual([]);
  });
});

describe("experienceMonths", () => {
  const now = new Date("2026-12-22T00:00:00Z");
  it("counts overlapping jobs once and runs an open job to now", () => {
    expect(experienceMonths([{ startDate: "2026-06", endDate: null }], now)).toBe(7);
    expect(experienceMonths([{ startDate: "2026-06", endDate: "2026-08" }, { startDate: "2026-07", endDate: "2026-09" }], now)).toBe(4);
    expect(experienceMonths([], now)).toBe(0);
  });
});
