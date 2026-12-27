import { describe, expect, it } from "vitest";
import { buildCandidateAnswers } from "./candidate-answers";
import { mapField, type FieldDescriptor, type FieldKind } from "./form-field-mapping";

const answers = buildCandidateAnswers(
  {
    basics: { fullName: "Jane Doe", email: "jane@example.com", phone: "(919) 555-0100", location: { city: "Raleigh", region: "North Carolina", country: "United States" }, links: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/jane" }, { label: "GitHub", url: "https://github.com/jane" }] },
    work: [], education: [], skills: [], projects: [], certifications: [],
  } as never,
  {} as never,
);
const map = (label: string, kind: FieldKind, options?: string[]) => mapField({ key: "f", label, kind, required: true, ...(options ? { options } : {}) } satisfies FieldDescriptor, answers);

describe("a question about contact details is not a box for them", () => {
  it.each([
    ["May we call your phone?", "radio"],
    ["May we call your phone?", "text"],
    ["Did you find us on LinkedIn?", "radio"],
    ["Did you find us on LinkedIn?", "text"],
    ["Is your name on a patent?", "text"],
    ["Email updates", "checkbox"],
    ["LinkedIn", "select"],
    ["Do you have an @acme.com email address?", "text"],
    ["Your @acme.com email", "text"],
    ["Are you on GitHub?", "textarea"],
  ] as const)("%s (%s)", (label, kind) => {
    const r = map(label, kind, kind === "radio" || kind === "select" ? ["Yes", "No"] : undefined);
    expect(r.kind === "VALUE" && /jane|555|linkedin\.com|github\.com/i.test(JSON.stringify(r))).toBe(false);
  });

  it.each([
    ["Email", "text", "jane@example.com"],
    ["Email (e.g. name@domain.com)", "email", "jane@example.com"],
    ["Phone", "tel", "(919) 555-0100"],
    ["Can you share your LinkedIn profile?", "text", "https://www.linkedin.com/in/jane"],
    ["Do you have a GitHub? If so, please share the link", "text", "https://github.com/jane"],
    ["What is your phone number?", "text", "(919) 555-0100"],
  ] as const)("still fills %s", (label, kind, value) => {
    expect(map(label, kind)).toMatchObject({ kind: "VALUE", value });
  });

  it("phone type, state and country pickers keep working", () => {
    expect(map("Phone Device Type", "select", ["Home", "Mobile"])).toMatchObject({ kind: "VALUE" });
    expect(map("State", "select", ["North Carolina", "Ohio"])).toMatchObject({ kind: "VALUE" });
    expect(map("Country", "combobox")).toMatchObject({ kind: "VALUE" });
    expect(map("Location (City)", "combobox")).toMatchObject({ kind: "VALUE" });
  });
});
