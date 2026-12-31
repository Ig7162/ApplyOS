import { describe, expect, it } from "vitest";
import { addSigns, holdsCandidate, isApplication, isCandidateField, NO_SIGNS } from "./application-like";
import { assembleProof, isProven, judgePage, rejudged } from "./proof";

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

  const email = { label: "Email", kind: "email", required: true, filled: true };
  const asked = (label: string, kind = "select") => ({ label, kind, required: true, filled: true });

  it("is never a lone email box, a sign-in step, a job alert or a newsletter", () => {
    for (const fields of [
      [email],
      [email, { label: "Phone", kind: "tel", required: true, filled: true }],
      [email, { label: "Password", kind: "password", required: true, filled: true }, { label: "Remember me", kind: "checkbox", required: false, filled: true }],
      [email, asked("Keywords", "text"), asked("Location", "text"), asked("How often should we send alerts?"), asked("Job category")],
    ]) {
      const proof = assembleProof([judgePage(fields, [], 1)], [], new Date());
      expect(proof.problems, fields.map((x) => x.label).join()).toContain("NOT_APPLICATION");
      expect(isProven(proof)).toBe(false);
    }
  });

  it("is still a short real form, with or without a resume or a name", () => {
    for (const fields of [
      [email, asked("Full name", "text")],
      [email, { label: "Resume", kind: "file", required: true, filled: true }],
      [email, asked("Are you 18 or older?"), asked("When can you start?", "date")],
    ]) expect(isProven(assembleProof([judgePage(fields, [], 1)], [], new Date())), fields.map((x) => x.label).join()).toBe(true);
  });

  it("adds up over the pages of one run", () => {
    let signs = addSigns(NO_SIGNS, [email]);
    expect(isApplication(signs)).toBe(false);
    signs = addSigns(signs, [asked("Are you 18 or older?")]);
    expect(isApplication(signs)).toBe(false);
    // The same question read twice is one answer.
    expect(isApplication(addSigns(signs, [asked("Are you 18 or older?")]))).toBe(false);
    expect(isApplication(addSigns(signs, [asked("When can you start?")]))).toBe(true);
  });

  it("judges a check stored before the rule again (United's email box)", () => {
    const old = { ...assembleProof([judgePage([email, name], [], 1)], [], new Date()), application: undefined };
    const page = { ...old.pages[0]!, required: 1, proven: ["email"] };
    const united = { ...old, required: 1, proven: 1, pages: [page] };
    expect(isProven(united)).toBe(true);
    expect(isProven(rejudged(united))).toBe(false);
    expect(rejudged(united).problems).toEqual(["NOT_APPLICATION"]);
    // An optional box was there too, or a name: left as it was.
    expect(isProven(rejudged({ ...united, optionalBlank: 1 }))).toBe(true);
    expect(isProven(rejudged(old))).toBe(true);
  });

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
