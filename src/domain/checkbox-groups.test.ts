import { describe, expect, it } from "vitest";
import { mapCheckboxGroup } from "./checkbox-groups";
import type { CandidateAnswers } from "./candidate-answers";

const who = { fullName: "Ada Lovelace", languages: ["English"], pronouns: "they/them", referralSource: "LinkedIn", remotePreference: "HYBRID", authorizedToWorkInUS: true } as unknown as CandidateAnswers;
const map = (label: string, options: string[], a = who, required = true) => mapCheckboxGroup({ label, required, options }, a);

describe("mapCheckboxGroup", () => {
  it("ticks the saved language, pronouns and source", () => {
    expect(map("Language Skill(s) (Check all that apply)", ["English (ENG)", "Spanish (SPA)"])).toEqual({ kind: "VALUE", value: ["English (ENG)"] });
    expect(map("Pronouns", ["She/Her/Hers", "He/Him/His", "They/Them/Theirs"])).toEqual({ kind: "VALUE", value: ["They/Them/Theirs"] });
    expect(map("How did you hear about Acme?", ["LinkedIn", "Indeed", "Other"])).toEqual({ kind: "VALUE", value: ["LinkedIn"] });
  });

  it("ticks only the work arrangement that was saved", () => {
    expect(map("What type of work environment are you seeking?", ["Remote", "Hybrid", "In-person"])).toEqual({ kind: "VALUE", value: ["Hybrid"] });
  });

  it("answers a yes/no drawn as boxes with one box", () => {
    expect(map("Are you legally authorized to work in the United States?", ["Yes", "No"])).toEqual({ kind: "VALUE", value: ["Yes"] });
  });

  it("never ticks Other for a source that is not listed", () => {
    expect(map("How did you hear about Acme?", ["Billboard", "Other"]).kind).toBe("NEEDS_HUMAN");
  });

  it("leaves experience, self-identification and unlinked questions", () => {
    expect(map("Which of the following have you personally done?", ["Profiled an application", "None of the above"]).kind).toBe("NEEDS_HUMAN");
    expect(map("Race", ["White", "Asian"]).kind).toBe("NEEDS_HUMAN");
    expect(map("Race", ["White", "Asian"], who, false).kind).toBe("SKIP");
    expect(map("Pronouns", ["They/Them"], { ...who, unlinked: new Set(["pronouns"]) } as CandidateAnswers).kind).toBe("NEEDS_HUMAN");
  });
});
