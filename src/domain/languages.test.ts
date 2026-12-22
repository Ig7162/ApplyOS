import { describe, expect, it } from "vitest";
import { commonAnswersSchema } from "@/db/types";
import type { CandidateAnswers } from "./candidate-answers";
import { isSpokenLanguageLabel, mapField, matchFirstLanguageOption, matchLanguageOptions, type FieldDescriptor } from "./form-field-mapping";
import { parseProfileForm } from "./profile-form";

const OPTIONS = ["English (ENG)", "Spanish (SPA)", "French (FRA)", "German (DEU)", "Japanese (JPN)", "Cantonese (CANT)"];
const answers: CandidateAnswers = { fullName: "Zelda Quimby", email: "z@example.test", languages: ["English", "Spanish"] };
const field = (over: Partial<FieldDescriptor>): FieldDescriptor => ({ key: "k", label: "Which languages do you speak?", kind: "text", required: true, ...over });

function profileForm(languages: string): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ fullName: "Zelda Quimby", email: "z@example.test", country: "US", languages })) fd.set(k, v);
  return fd;
}

describe("saved languages", () => {
  it("defaults to none for rows saved before the field existed", () => {
    expect(commonAnswersSchema.parse({}).languages).toEqual([]);
  });

  it("trims and de-duplicates the comma-separated input", () => {
    const r = parseProfileForm(profileForm(" English , spanish,, ENGLISH "));
    expect(r.ok && r.value.commonAnswers.languages).toEqual(["English", "spanish"]);
  });

  it.each([
    ["more than 10", Array.from({ length: 11 }, (_, i) => `L${i}`).join(",")],
    ["over 40 characters", "x".repeat(41)],
  ])("rejects %s", (_name, input) => {
    const r = parseProfileForm(profileForm(input));
    expect(!r.ok && r.fieldErrors["common.languages"]).toBeTruthy();
  });
});

describe("language questions", () => {
  it("recognizes spoken-language wordings and leaves programming and level questions alone", () => {
    for (const label of ["Language Skill(s) (Check all that apply)✱", "What languages do you speak?", "Are you fluent in any language other than English?"]) {
      expect(isSpokenLanguageLabel(label)).toBe(true);
    }
    for (const label of ["Which programming languages are you proficient in?", "What is your level of English language proficiency?", "Preferred name"]) {
      expect(isSpokenLanguageLabel(label)).toBe(false);
    }
  });

  it("matches the language as a word", () => {
    expect(matchLanguageOptions(OPTIONS, ["english", "Spanish"])).toEqual(["English (ENG)", "Spanish (SPA)"]);
    expect(matchLanguageOptions(["Englishman", "Not fluent in English"], ["English"])).toEqual([]);
    expect(matchFirstLanguageOption(OPTIONS, ["Spanish", "English"])).toBe("Spanish (SPA)");
    expect(matchFirstLanguageOption(["English - Basic", "English - Native"], ["English"])).toBeNull();
  });

  it("answers by field kind", () => {
    expect(mapField(field({}), answers)).toEqual({ kind: "VALUE", value: "English, Spanish" });
    expect(mapField(field({ kind: "select", options: OPTIONS }), answers)).toEqual({ kind: "VALUE", value: "English (ENG)" });
    expect(mapField(field({ kind: "combobox" }), answers)).toMatchObject({ value: "English" });
    expect(mapField(field({ kind: "combobox", multi: true }), answers)).toMatchObject({ value: ["English", "Spanish"] });
    expect(mapField(field({ kind: "radio", options: ["Yes", "No"] }), answers)).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_MATCHING_OPTION" });
    expect(mapField(field({}), { ...answers, languages: undefined })).toEqual({ kind: "NEEDS_HUMAN", reason: "NO_ANSWER" });
  });
});
