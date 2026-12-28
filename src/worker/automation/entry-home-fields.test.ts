import { describe, expect, it } from "vitest";
import type { CandidateAnswers } from "@/domain/candidate-answers";
import { withEntries } from "./generic/refine";
import type { GenericField } from "./generic/scan";
import { mapWorkdayField } from "./workday/rules";

const answers = {
  fullName: "Sam Sample",
  email: "sam@example.com",
  phone: "(919) 555-0100",
  city: "Wilmington",
  region: "NC",
  country: "United States",
  postalCode: "28403",
  history: { work: [{ title: "Developer", company: "Acme", location: "Austin, TX", startDate: "2024-01", endDate: null, highlights: [] }], education: [] },
} as unknown as CandidateAnswers;

const field = (label: string): GenericField => ({
  aid: label,
  selector: `[data-x="${label}"]`,
  label,
  kind: "text",
  required: false,
  filled: false,
  panel: { section: "experience", heading: 0 },
}) as unknown as GenericField;

describe("a question about the candidate under a work-history heading", () => {
  it.each(["Are you currently legally authorized to work in the United States *", "Will you now or in the future require sponsorship *"])("is not the job's: %s", (label) => {
    const [, mine] = withEntries(["Company Name", label].map(field));
    expect(mine).toMatchObject({ label });
    expect(mine).not.toHaveProperty("entry");
    // Also where the site numbers its entries itself.
    const numbered = withEntries(["Company Name", label].map((l) => ({ ...field(l), panel: { section: "experience" as const, heading: -1, at: 0 } })));
    expect(numbered[0]).toHaveProperty("entry");
    expect(numbered[1]).not.toHaveProperty("entry");
  });

  it.each(["Are you currently employed here", "Do you still work here *"])("stays with the job: %s", (label) => {
    expect(withEntries(["Company Name", label].map(field))[1]).toHaveProperty("entry");
  });
});

describe("contact boxes of a work-history entry (scan panel)", () => {
  const fields = withEntries(["Company Name", "Company Phone Number", "Country", "City", "State", "Zip Code"].map(field));
  const map = (name: string) =>
    mapWorkdayField(fields.find((f) => f.label.startsWith(name))!, { answers, eeo: null, step: undefined, assigned: { experience: new Map([[1, 0]]), education: new Map() } });

  it("fills the employer's name from the saved job", () => {
    expect(map("Company Name")).toEqual({ kind: "VALUE", value: "Acme" });
  });

  it.each(["Company Phone Number", "Country", "City", "State", "Zip Code"])("never puts the candidate's own %s on an employer", (name) => {
    expect(map(name)).toEqual({ kind: "SKIP" });
  });
});
