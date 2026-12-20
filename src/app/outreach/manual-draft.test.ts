import { describe, expect, it } from "vitest";
import { manualDraftFieldErrors, parseManualDraftForm } from "./manual-draft";

function form(values: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [key, value] of Object.entries(values)) fd.set(key, value);
  return fd;
}

const email = {
  applicationId: "",
  channel: "EMAIL",
  recruiterName: "Pat Recruiter",
  recruiterEmail: "Pat@Example.com",
  recruiterLinkedinUrl: "",
  subject: "Interested in the role",
  message: "Hi Pat,\n\nI applied last week and wanted to say hello.",
};

describe("parseManualDraftForm", () => {
  it("accepts an email draft, treating blank optional fields as not given", () => {
    const result = parseManualDraftForm(form(email));
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.recruiterEmail).toBe("pat@example.com");
      expect(result.data.applicationId).toBeUndefined();
      expect(result.data.generatedMessage).toContain("applied last week");
    }
  });

  it("accepts a LinkedIn draft with no subject", () => {
    const result = parseManualDraftForm(
      form({ ...email, channel: "LINKEDIN", recruiterEmail: "", subject: "", recruiterLinkedinUrl: "https://www.linkedin.com/in/pat" }),
    );
    expect(result.success).toBe(true);
  });

  it("rejects what the drafts table would reject anyway", () => {
    const bad: Record<string, string>[] = [
      { ...email, subject: "" }, // email needs a subject
      { ...email, recruiterEmail: "" }, // email needs an address
      { ...email, subject: "Hi\r\nBcc: x@y.z" }, // header injection
      { ...email, message: "   " }, // blank message
      { ...email, applicationId: "not-a-uuid" },
      { ...email, channel: "SMS" },
      { ...email, channel: "LINKEDIN", recruiterEmail: "", recruiterLinkedinUrl: "http://www.linkedin.com/in/pat" }, // not https
    ];
    for (const values of bad) {
      expect(parseManualDraftForm(form(values)).success, JSON.stringify(values)).toBe(false);
    }
  });

  it("reports message errors under the form's field name", () => {
    const result = parseManualDraftForm(form({ ...email, message: "" }));
    if (result.success) throw new Error("expected failure");
    expect(manualDraftFieldErrors(result.error).message?.length).toBeGreaterThan(0);
  });
});
