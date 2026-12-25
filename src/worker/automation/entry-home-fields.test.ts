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
