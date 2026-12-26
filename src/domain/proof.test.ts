import { describe, expect, it } from "vitest";
import { assembleProof, currentProof, isProven, judgePage, proofDetail, proofLine, requiredSet, uncheckedProof, type Intended, type ProofField } from "./proof";

const at = new Date("2026-12-26T10:00:00Z");
const field = (over: Partial<ProofField> = {}): ProofField => ({ label: "First Name", kind: "text", required: true, filled: true, value: "Sam", ...over });
const wrote = (over: Partial<Intended> = {}): Intended => ({ label: "First Name", nth: 0, kind: "text", expected: ["Sam"], ...over });
const prove = (fields: ProofField[], intended: Intended[] = [], problems: Parameters<typeof assembleProof>[1] = []) => assembleProof([judgePage(fields, intended, 1)], problems, at);

describe("proof", () => {
  it("is proven when every required field holds what was written", () => {
    const p = prove([field(), field({ label: "Website", required: false, filled: false, value: undefined })], [wrote()]);
    expect(p).toMatchObject({ required: 1, proven: 1, optionalBlank: 1, unproven: [], problems: [] });
    expect(isProven(p)).toBe(true);
    expect(proofLine(p)).toBe("1 of 1 required answer checked");
    expect(proofDetail(p)).toBeNull();
  });

  it.each([
    ["an empty required field", field({ filled: false, value: undefined }), "EMPTY"],
    ["another value than the one written", field({ value: "Pat" }), "CHANGED"],
    ["the site's own complaint", field({ invalid: true }), "ERROR"],
    ["a value that cannot be read", field({ value: undefined }), "NOT_CHECKED"],
  ])("does not prove %s", (_name, f, reason) => {
    const p = prove([f], [wrote()]);
    expect(p.unproven).toEqual([{ label: "First Name", reason, required: true }]);
    expect(isProven(p)).toBe(false);
    expect(proofDetail(p)).toContain("First Name");
  });

  it("compares a choice by its option and a picker by what it showed", () => {
    const radio = field({ label: "Visa?", kind: "radio", value: "No", options: ["Yes", "No"] });
    expect(isProven(prove([radio], [wrote({ label: "Visa?", kind: "radio", expected: ["Yes"], options: ["Yes", "No"] })]))).toBe(false);
    const school = field({ label: "School", kind: "combobox", value: "Another College" });
    expect(prove([school], [wrote({ label: "School", kind: "combobox", expected: undefined, seen: ["UNC Wilmington"] })]).unproven[0]?.reason).toBe("CHANGED");
  });

  it("an optional answer ApplyOS wrote must still hold; an untouched optional blank is fine", () => {
    const p = prove([field({ label: "Website", required: false, filled: false, value: undefined })], [wrote({ label: "Website" })]);
    expect(p.unproven).toEqual([{ label: "Website", reason: "EMPTY", required: false }]);
    expect(isProven(p)).toBe(false);
  });

  it("tells same-named fields apart by their order", () => {
    const fields = [field({ value: "Sam" }), field({ value: "Lee" })];
    expect(isProven(prove(fields, [wrote(), wrote({ nth: 1, expected: ["Lee"] })]))).toBe(true);
    expect(isProven(prove(fields, [wrote(), wrote({ nth: 1, expected: ["Kim"] })]))).toBe(false);
  });

  it("is never proven with a page problem, or with nothing read", () => {
    expect(isProven(prove([field()], [], ["NEXT"]))).toBe(false);
    expect(isProven(prove([]))).toBe(false);
    expect(isProven(uncheckedProof(at))).toBe(false);
    expect(proofDetail(uncheckedProof(at))).toContain("Couldn't double-check this form");
  });

  it("adds up pages and scrubs labels", () => {
    const p = assembleProof([judgePage([field({ label: "Ask jo@example.com", filled: false })], [], 2), judgePage([field()], [], 1)], [], at);
    expect(p).toMatchObject({ required: 2, proven: 1 });
    expect(p.pages.map((x) => x.page)).toEqual([1, 2]);
    expect(p.unproven[0]?.label).toBe("Ask [email]");
  });

  it("belongs to one attempt, and notices a late required field", () => {
    expect(currentProof({ ...prove([field()]), attempt: 1 }, 2)).toBeNull();
    expect(requiredSet([field()])).not.toBe(requiredSet([field(), field({ label: "Why us?", filled: false })]));
  });
});
