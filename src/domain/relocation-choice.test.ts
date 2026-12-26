import { describe, expect, it } from "vitest";
import { mapField } from "./form-field-mapping";
import { acceptEquivalent, matchEquivalent } from "./option-equivalence";
import { findPrepared } from "./prepared";
import { chooseSavedOption } from "./saved-choice";

const answers = { willingToRelocate: true, languages: [] as string[] } as unknown as Parameters<typeof mapField>[1];
const pick = (options: string[], value = "Yes") => {
  const i = chooseSavedOption("relocation", options, value);
  return i === null ? null : options[i];
};
const field = (label: string, options: string[]) => ({ key: "f", label, kind: "select" as const, required: true, options });

describe("a plain saved 'willing to relocate' never means abroad", () => {
  it("leaves the field to the user when the only yes covers outside the US", () => {
    for (const abroad of ["Yes, US or Non US", "Yes, internationally", "Yes, anywhere in the world", "Yes, within the US or abroad", "Yes, US and Non-US locations"]) {
      expect(pick([abroad, "No"]), abroad).toBeNull();
      expect(matchEquivalent([abroad, "No"], { rule: "relocation", yesNo: true, values: ["Yes"] }), abroad).toBeNull();
      expect(acceptEquivalent({ rule: "relocation", yesNo: true, values: ["Yes"] }, abroad), abroad).toBe(false);
    }
  });
  it("prefers the one US option", () => {
    expect(pick(["Yes, US or Non US", "Yes, US only", "No"])).toBe("Yes, US only");
    expect(pick(["Yes, internationally", "Yes, domestically", "No"])).toBe("Yes, domestically");
    expect(pick(["Yes, anywhere in the world", "Yes, within the United States", "No"])).toBe("Yes, within the United States");
  });
  it("keeps an option that rules abroad out, and ordinary yes / no", () => {
    expect(pick(["Yes, US only, excluding international", "No"])).toBe("Yes, US only, excluding international");
    expect(pick(["Yes", "No"])).toBe("Yes");
    expect(pick(["Yes, US or Non US", "No"], "No")).toBe("No");
  });
  it("never fills the GDIT style dropdown or a question about moving abroad through the rules", () => {
    const gdit = mapField(field("Are you willing to relocate?", ["Yes, US or Non US", "No"]), answers);
    expect(JSON.stringify(gdit)).not.toContain("Non US");
    const abroad = mapField(field("Are you willing to relocate internationally?", ["Yes", "No"]), answers);
    expect(abroad.kind).not.toBe(mapField(field("Are you willing to relocate?", ["Yes", "No"]), answers).kind);
  });
});

describe("an answer kept from before", () => {
  it("is not typed back when a rule chose abroad; the user's own is", () => {
    const q = { label: "Are you willing to relocate?", kind: "select" as const, options: ["Yes, US or Non US", "No"] };
    const kept = (origin: "rules" | "you") => [{ labelKey: "are you willing to relocate", kind: "select" as const, values: ["Yes, US or Non US"], origin }];
    expect(findPrepared(q, kept("rules"))).toBeNull();
    expect(findPrepared(q, kept("you"))).toMatchObject({ origin: "you" });
  });
});
