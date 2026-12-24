import { describe, expect, it } from "vitest";
import type { FillReportEntry } from "./fill-report";
import { isLearnableQuestion } from "./learned-answers";
import { reportEntry } from "./fill-report";
import { checkFixValues, inlineFix, withFixOptions } from "./inline-fix";

const entry = (label: string, kind: string, over: Partial<FillReportEntry> = {}): FillReportEntry => ({
  label, kind, required: true, outcome: "NEEDS_YOU", source: "none", ...over,
});

describe("inlineFix", () => {
  it("offers text, textarea and the recorded choices", () => {
    expect(inlineFix(entry("Favorite editor", "text"))?.input).toBe("text");
    expect(inlineFix(entry("Anything else we should know", "textarea", { outcome: "FAILED" }))?.input).toBe("textarea");
    expect(inlineFix(entry("Preferred team", "select", { options: ["Infra", "Web"] }))).toEqual({ input: "select", options: ["Infra", "Web"] });
    expect(inlineFix(entry("Teams you like", "checkboxes", { options: ["Infra", "Web"] }))?.input).toBe("checklist");
    expect(inlineFix(entry("Preferred team", "radio"))).toEqual({ input: "text", options: [] });
  });

  it.each([
    ["Gender", "select"],
    ["Are you a protected veteran?", "radio"],
    ["Create a password", "text"],
    ["Cover letter", "file"],
    ["Signature", "text"],
    ["I agree to the privacy policy", "select"],
    ["Please certify your answers are true", "text"],
    ["Complete the CAPTCHA", "text"],
    ["Subscribe", "checkbox"],
    ["Phone number", "text"],
    ["Home address", "text"],
    ["Date of birth", "date"],
    ["How old are you?", "text"],
    ["Today's date", "date"],
    ["Date", "date"],
    ["Social security number", "tel"],
    ["Are you a US citizen?", "radio"],
    ["Salary expectations and security clearance level", "text"],
    ["Export control status", "text"],
    ["I consent to a background check", "text"],
    ["GPA", "text"],
    ["Are you open to weekends?", "yesno"],
  ])("leaves %s to the browser", (label, kind) => {
    expect(inlineFix(entry(label, kind))).toBeNull();
  });

  it("lets the user type salary, start date, links, email, phone and dates", () => {
    expect(inlineFix(entry("Desired salary", "text"))?.input).toBe("text");
    expect(inlineFix(entry("Salary range", "select", { options: ["$80k", "$90k"] }))?.input).toBe("select");
    expect(inlineFix(entry("Start date", "text"))?.input).toBe("text");
    expect(inlineFix(entry("Earliest start date", "date"))?.input).toBe("date");
    for (const label of ["LinkedIn profile", "GitHub URL", "Portfolio website"]) expect(inlineFix(entry(label, "text"))?.input).toBe("url");
    expect(inlineFix(entry("Website", "url"))?.input).toBe("url");
    expect(inlineFix(entry("Email", "email"))?.input).toBe("email");
    expect(inlineFix(entry("Phone number", "tel"))?.input).toBe("tel");
  });

  it("does not make those answers learnable", () => {
    for (const [label, kind] of [["Desired salary", "text"], ["Start date", "text"], ["LinkedIn profile", "text"], ["Website", "url"], ["Email", "email"], ["Phone number", "tel"], ["Earliest start date", "date"]] as const) {
      expect(isLearnableQuestion({ label, kind })).toBe(false);
    }
  });

  it("validates links, emails, phones and dates", () => {
    const check = (input: "url" | "email" | "tel" | "date", value: string) => checkFixValues({ input, options: [] }, [value])?.[0] ?? null;
    expect(check("url", "https://github.com/someone")).toBe("https://github.com/someone");
    for (const bad of ["http://x.com", "javascript:alert(1)", "data:text/html,x", "github.com/someone", "https://a b.com"]) expect(check("url", bad)).toBeNull();
    expect(check("email", "a@b.co")).toBe("a@b.co");
    expect(check("email", "a@b")).toBeNull();
    expect(check("tel", "+1 (910) 555-0100")).toBe("+1 (910) 555-0100");
    for (const bad of ["call me", "123", "((((((((", "910.555.0100"]) expect(check("tel", bad)).toBeNull();
    expect(check("date", "2027-01-04")).toBe("01/04/2027");
    expect(check("date", "01/04/2027")).toBe("01/04/2027");
    expect(check("date", "2027-02-30")).toBeNull();
    expect(check("date", "soon")).toBeNull();
  });

  it("only takes required, open, uniquely labelled items", () => {
    expect(inlineFix(entry("Favorite editor", "text", { required: false }))).toBeNull();
    expect(inlineFix(entry("Favorite editor", "text", { outcome: "FILLED" }))).toBeNull();
    expect(inlineFix(entry("Favorite editor", "text", { source: "eeo" }))).toBeNull();
    const twice = [entry("Details", "text"), entry("Details", "text")];
    expect(inlineFix(twice[0]!, twice)).toBeNull();
    expect(inlineFix(entry("Pick one", "select", { options: ["Male", "Female"] }))).toBeNull();
  });

  it("checks values against the input", () => {
    const select = { input: "select" as const, options: ["Infra", "Web"] };
    expect(checkFixValues(select, ["web"])).toEqual(["Web"]);
    expect(checkFixValues(select, ["Data"])).toBeNull();
    expect(checkFixValues(select, ["Web", "Infra"])).toBeNull();
    expect(checkFixValues({ input: "text", options: [] }, ["  a\nb "])).toEqual(["a b"]);
    expect(checkFixValues({ input: "text", options: [] }, ["  "])).toBeNull();
  });

  it("records options only on open entries, and reportEntry keeps them", () => {
    const fields = [{ label: "Preferred team", kind: "select", required: true, filled: false, eeo: false, options: ["Infra"] }];
    const result = withFixOptions([entry("Preferred team", "select")], fields);
    expect(result.changed).toBe(true);
    expect(reportEntry(result.entries[0]!).options).toEqual(["Infra"]);
    expect(withFixOptions([entry("Preferred team", "select", { outcome: "FILLED" })], fields).changed).toBe(false);
  });
});
