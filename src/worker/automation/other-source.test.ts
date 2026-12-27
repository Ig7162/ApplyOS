import { describe, expect, it } from "vitest";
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
