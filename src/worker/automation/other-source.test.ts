import { describe, expect, it } from "vitest";
import { followUpAt, followUpGate } from "@/domain/follow-up";
import { gatedResult, otherSourceText } from "./follow-up-step";
import type { LocatedField } from "./recheck";

const child = { label: "Please specify", kind: "text", required: false, selector: "#c" } as unknown as LocatedField;

describe("the box under an Other source", () => {
  it("takes the saved source in words, required or not", () => {
    expect(gatedResult({ gate: "MET", askedSource: true }, child, { kind: "SKIP" }, "SimplifyJobs")).toEqual({ kind: "VALUE", value: "SimplifyJobs" });
  });
  it("stays as it was without a saved source or for another parent", () => {
    expect(gatedResult({ gate: "MET", askedSource: true }, child, { kind: "SKIP" }, undefined)).toEqual({ kind: "SKIP" });
    expect(otherSourceText({ gate: "MET" }, child, "SimplifyJobs")).toBeNull();
    expect(otherSourceText({ gate: "MET", askedSource: true }, child, "Other")).toBeNull();
  });
});

describe("a box about Other that does not start with 'if'", () => {
  const list = { label: "How did you hear about this job?*", kind: "combobox" };
  it("belongs to the list above, and is skipped when a named source was chosen", () => {
    for (const label of ["How did you hear about this job? If you selected 'Other', specify", "Other source (please specify)", "Please tell us how you heard about us if you chose Other"]) {
      const found = followUpAt([list, { label, kind: "text" }], 1);
      expect(found).toEqual({ condition: { on: "other" }, parent: 0 });
      expect(followUpGate(found!.condition, list, ["Job board"])).toBe("UNMET");
      expect(followUpGate(found!.condition, list, ["Other"])).toBe("MET");
    }
  });
  it("is its own question without that list above", () => {
    expect(followUpAt([{ label: "LinkedIn", kind: "text" }, { label: "How did you hear about us? (if other, specify)", kind: "text" }], 1)).toBeNull();
  });
});
