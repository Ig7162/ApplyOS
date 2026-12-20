import { describe, expect, it } from "vitest";
import { parseCriteriaForm, splitList } from "./criteria-form";

const form = (entries: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};

describe("criteria form", () => {
  it("splits lists on commas, semicolons and new lines without duplicates", () => {
    expect(splitList("a, b;c\nB , ,d")).toEqual(["a", "b", "c", "d"]);
    expect(splitList(null)).toEqual([]);
  });
  it("parses a valid form", () => {
    const r = parseCriteriaForm(form({ titleKeywords: "software engineer, new grad", requireAnyOf: "engineer", excludeWords: "senior", cities: "Raleigh", states: "nc", includeRemote: "on", maxYears: "1" }));
    expect(r.ok && r.criteria).toMatchObject({ titleKeywords: ["software engineer", "new grad"], states: ["NC"], includeRemote: true, usOnly: false, maxYears: 1 });
  });
  it("reports problems per field", () => {
    const r = parseCriteriaForm(form({ titleKeywords: "", states: "North Carolina", maxYears: "abc" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.fieldErrors).sort()).toEqual(["maxYears", "states", "titleKeywords"]);
  });
});
