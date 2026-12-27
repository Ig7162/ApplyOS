import { describe, expect, it } from "vitest";
import { aiBlockReason, type KnownFacts } from "./ai-answer";
import { isSpokenLanguageLabel } from "./form-field-mapping";
import { homeAddressPart } from "./home-address";

const facts = { sponsorship: true, workAuthorization: true, relocation: true, previouslyEmployed: true } as KnownFacts;

describe("Avature wordings", () => {
  it("takes Home Address as the candidate's own street line", () => expect(homeAddressPart("Home Address *")).toBeTruthy());
  it("answers Language from the saved list", () => {
    expect(isSpokenLanguageLabel("Language")).toBe(true);
    expect(isSpokenLanguageLabel("Programming language")).toBe(false);
  });
  it.each(["Written level", "Spoken level", "Proficiency level", "Is current position? ", "I currently work here"])("never asks the model %s", (label) =>
    expect(aiBlockReason({ label, kind: "select", options: ["A", "B"] }, facts)).not.toBeNull(),
  );
});
