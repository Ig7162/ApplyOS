import { describe, expect, it } from "vitest";
import { appliedBefore, companyAllowance, companyCapSchema, type CompanyApplication } from "./company-cap";

describe("companyAllowance", () => {
  it("counts the same company however it is written, up to the cap", () => {
    const a = companyAllowance(["Acme, Inc.", "Acme"], 3);
    expect(a.take("ACME")).toBe(true);
    a.add("ACME");
    expect(a.take("Acme")).toBe(false);
    expect(a.take("Globex")).toBe(true);
  });

  it("takes 1 to 20", () => {
    expect(companyCapSchema.parse("5")).toBe(5);
    expect(companyCapSchema.safeParse(0).success).toBe(false);
    expect(companyCapSchema.safeParse(21).success).toBe(false);
  });
});

describe("appliedBefore", () => {
  const app = (over: Partial<CompanyApplication>): CompanyApplication => ({ id: "a", company: "Acme", createdAt: new Date(1), submittedAt: null, discarded: false, ...over });
  const ago = (d: Date) => `t${d.getTime()}`;

  it("says when one was sent, else that one exists", () => {
    expect(appliedBefore([app({ submittedAt: new Date(5) }), app({ id: "b" })], "Acme Inc", null, ago)).toBe("You applied here before · t5");
    expect(appliedBefore([app({})], "Acme", null, ago)).toBe("You have another application here · started t1");
  });

  it("ignores this row's own application, other companies and discarded ones", () => {
    expect(appliedBefore([app({})], "Acme", "a", ago)).toBeNull();
    expect(appliedBefore([app({ company: "Globex" })], "Acme", null, ago)).toBeNull();
    expect(appliedBefore([app({ discarded: true })], "Acme", null, ago)).toBeNull();
  });
});
