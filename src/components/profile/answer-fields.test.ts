import { describe, expect, it } from "vitest";
import type { TopQuestion } from "@/domain/handoff-killer";
import { COUNTED, groupOfError, stoppedByField, unsetAnswers, unsetByGroup, unsetOnTabs } from "./answer-fields";

describe("answers tab rules", () => {
  it("counts every common question as unset with no profile", () => {
    const unset = unsetAnswers(null);
    expect(unset.size).toBe(Object.keys(COUNTED).length);
    expect(unsetByGroup(unset).eligibility).toBe(7);
    expect(unsetOnTabs(null)).toEqual({ basics: 5, experience: 4 });
  });

  it("treats a saved No as set, and an empty list as unset", () => {
    const profile = { preferences: { willingToRelocate: false }, commonAnswers: { usCitizen: false, languages: [] } };
    const unset = unsetAnswers(profile as never);
    expect(unset.has("usCitizen")).toBe(false);
    expect(unset.has("willingToRelocate")).toBe(false);
    expect(unset.has("languages")).toBe(true);
  });

  it("names the group of a server error", () => {
    expect(groupOfError("common.pronouns")).toBe("screening");
    expect(groupOfError("common.residenceState")).toBe("location");
    expect(groupOfError("pref.noticePeriodDays")).toBe("preferences");
    expect(groupOfError("pref.requiresSponsorship")).toBe("eligibility");
    expect(groupOfError("basics.email")).toBeNull();
  });

  it("counts each stopped application once per answer", () => {
    const q = (field: string, applicationIds: string[]) => ({ mode: "profile", fix: { field, href: "" }, applicationIds }) as unknown as TopQuestion;
    expect(stoppedByField([q("Sponsorship", ["a", "b"]), q("Sponsorship", ["b"]), q("GitHub link", ["c"])])).toEqual({ needsSponsorshipNow: ["a", "b"] });
  });
});
