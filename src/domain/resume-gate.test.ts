import { describe, expect, it } from "vitest";
import { isResumeGate } from "./ready-check";

const gate = { heading: "Apply with resume", text: "Upload your resume and we'll automatically fill out your application", buttons: ["Upload Resume"], filled: false, uploads: 1, others: 0 };

describe("a pop-up that asks only for the resume", () => {
  it("is one", () => expect(isResumeGate(gate)).toBe(true));
  it("is not one with anything else in it", () => {
    expect(isResumeGate({ ...gate, others: 1 })).toBe(false);
    expect(isResumeGate({ ...gate, uploads: 2 })).toBe(false);
    expect(isResumeGate({ ...gate, text: `${gate.text}. By uploading you agree to our Terms.` })).toBe(false);
    expect(isResumeGate({ ...gate, text: "Sign in to upload your resume" })).toBe(false);
    expect(isResumeGate({ ...gate, buttons: ["Upload Resume", "I accept"] })).toBe(false);
    expect(isResumeGate({ ...gate, heading: "Upload your photo", text: "Add a picture" })).toBe(false);
  });
});
