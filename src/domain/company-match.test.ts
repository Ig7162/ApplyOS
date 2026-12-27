import { describe, expect, it } from "vitest";
import { companyKey, rankContacts, titleRelevance, type RankableContact } from "./company-match";

describe("companyKey", () => {
  it.each([
    ["Stripe, Inc.", "stripe"],
    ["The Home Depot", "Home Depot"],
    ["Acme Technologies LLC", "ACME"],
    ["Sierra Labs, Inc", "sierra"],
    ["Amazon.com, Inc.", "Amazon Web Services"],
    ["Meta Platforms, Inc.", "Facebook"],
    ["Alphabet Inc.", "Google LLC"],
    ["OpenAI", "Open AI"],
    ["warby-parker", "Warby Parker"],
    ["JPMorgan Chase & Co.", "JPMorgan"],
    ["Nestlé", "Nestle"],
  ])("treats %s and %s as one company", (a, b) => {
    expect(companyKey(a)).toBe(companyKey(b));
  });

  it("does not empty a name made only of suffix words, or merge different companies", () => {
    expect(companyKey("The Company")).toBe("company");
    expect(companyKey("Labs")).toBe("labs");
    expect(companyKey("Apple")).not.toBe(companyKey("Applied Materials"));
    expect(companyKey("  ")).toBe("");
  });
});

describe("rankContacts", () => {
  const c = (name: string, over: Partial<RankableContact> = {}): RankableContact & { name: string } => ({
    name, relationship: "other", uncwAlum: false, title: "Accountant", connectedOn: null, ...over,
  });

  it("orders by closeness, then title, then recency", () => {
    const ranked = rankContacts([
      c("stranger-old", { connectedOn: "2020-01-01" }),
      c("stranger-new", { connectedOn: "2026-01-01" }),
      c("stranger-eng", { title: "Software Engineer II" }),
      c("uncw", { uncwAlum: true }),
      c("classmate", { relationship: "classmate" }),
      c("coworker", { relationship: "coworker" }),
    ]).map((x) => x.name);
    expect(ranked).toEqual(["coworker", "classmate", "uncw", "stranger-eng", "stranger-new", "stranger-old"]);
  });

  it("scores titles for software roles", () => {
    expect(titleRelevance("Engineering Manager")).toBe(2);
    expect(titleRelevance("Senior Technical Recruiter")).toBe(2);
    expect(titleRelevance("Sales Engineer")).toBe(1);
    expect(titleRelevance("Chef")).toBe(0);
  });
});
