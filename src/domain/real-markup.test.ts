import { describe, expect, it } from "vitest";
import { DECLINE_RE } from "./eeo-mapping";
import { mapField, type FieldDescriptor } from "./form-field-mapping";
import { chooseSavedOption } from "./saved-choice";

const OPTIONS = ["Python 3", "Python 2", "Java", "C++", "C#", "Javascript", "Typescript"];
const language = (saved: string, options: string[] = OPTIONS) => {
  const i = chooseSavedOption("codingLanguage", options, saved);
  return i === null ? null : options[i];
};

describe("coding language versions", () => {
  it("takes the highest version when the saved name has none", () => {
    expect(language("Python")).toBe("Python 3");
    expect(language("Java", ["Java 8", "Java 17", "Javascript"])).toBe("Java 17");
    expect(language("Python", ["Python 3.9", "Python 3.12"])).toBe("Python 3.12");
  });
  it("keeps a named version and different languages apart", () => {
    expect(language("Python 2")).toBe("Python 2");
    expect(language("JavaScript")).toBe("Javascript");
    expect(language("C")).toBeNull();
    expect(language("Python", ["Python with Django", "Python with Flask"])).toBeNull();
  });
});

const base = { authorizedToWorkInUS: true, requiresSponsorship: false, firstName: "Z", lastName: "Q", fullName: "Z Q", email: "z@example.test", postalCode: "28403" };
const text = (label: string): FieldDescriptor => ({ key: "k", label, kind: "text", required: true });
const source = (options: string[]): FieldDescriptor => ({ key: "s", label: "How did you hear about us?", kind: "select", required: true, options });

describe("real-page wordings", () => {
  it("reads one-word Zipcode as the postal code", () => {
    for (const label of ["Zipcode", "Zip code", "Postcode", "Zip Code*"]) expect(mapField(text(label), base, null)).toMatchObject({ kind: "VALUE", value: "28403" });
  });
  it("counts Choose not to disclose as declining", () => {
    expect(DECLINE_RE.test("Choose not to disclose")).toBe(true);
    expect(DECLINE_RE.test("I choose not to self-identify")).toBe(true);
    expect(DECLINE_RE.test("Female")).toBe(false);
  });
  const list = ["Career Fair", "Corporate Website", "Employee Referral", "LinkedIn", "Unsolicited"];
  it("uses where the job was found only after the saved source, flagged, and before Other", () => {
    const mine = { ...base, referralSource: "Handshake", jobOrigin: "company_site" as const };
    expect(mapField(source([...list, "Other"]), mine, null)).toMatchObject({ kind: "VALUE", value: "Corporate Website", flag: "check" });
    expect(mapField(source([...list, "Other"]), { ...mine, referralSource: "LinkedIn" }, null)).not.toHaveProperty("flag");
    expect(mapField(source(list), { ...mine, jobOrigin: "job_board" }, null)).toMatchObject({ kind: "NEEDS_HUMAN" });
    expect(mapField(source(["Career Fair", "Employee Referral"]), mine, null)).toMatchObject({ kind: "NEEDS_HUMAN" });
  });
});
