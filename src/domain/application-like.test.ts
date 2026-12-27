import { describe, expect, it } from "vitest";
import { holdsCandidate, isCandidateField } from "./application-like";
import { assembleProof, isProven, judgePage } from "./proof";

const f = (label: string, kind = "text", filled = true) => ({ label, kind, filled });

describe("is it an application", () => {
  it("knows the candidate's own boxes", () => {
    for (const label of ["First Name*", "Last name", "Given Name", "Family Name", "Full legal name", "Name", "Email Address", "Phone Number"]) expect(isCandidateField(f(label)), label).toBe(true);
    expect(isCandidateField(f("Resume/CV*", "file"))).toBe(true);
    expect(isCandidateField(f("Contact", "tel"))).toBe(true);
  });
  it("counts nothing else", () => {
    for (const label of ["Select how often (in days) to receive an alert:", "Search by Keyword", "Ask Me Something", "Company name", "School Name", "How did you hear about us?"])
      expect(isCandidateField(f(label)), label).toBe(false);
    expect(isCandidateField(f("attachment", "file"))).toBe(false);
    expect(holdsCandidate([f("Email", "email", false)])).toBe(false);
  });
  const alert = { label: "Select how often (in days) to receive an alert:", kind: "text", required: true, filled: true };
  const name = { label: "First Name", kind: "text", required: true, filled: true };
  const question = { label: "Why us?", kind: "textarea", required: true, filled: true };

  it("proves nothing about a form the candidate is not on", () => {
    const proof = assembleProof([judgePage([alert], [], 1)], [], new Date());
    expect(proof.problems).toContain("NOT_APPLICATION");
    expect(isProven(proof)).toBe(false);
  });
  it("counts an earlier page of the same application", () => {
    expect(isProven(assembleProof([judgePage([name], [], 1), judgePage([question], [], 2)], [], new Date()))).toBe(true);
    expect(isProven(assembleProof([judgePage([question], [], 2)], [], new Date(), true))).toBe(true);
    expect(isProven(assembleProof([judgePage([question], [], 2)], [], new Date()))).toBe(false);
  });
});
