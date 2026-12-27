import { describe, expect, it } from "vitest";
import { defaultReason, differsFromRule, needsCheck, routeOf, sourceLine, withReceipt } from "./answer-source";
import { ASK_NOTE } from "./corrections";
import { fillReportEntriesSchema, reportEntry, type FillReportEntry } from "./fill-report";

type Input = Parameters<typeof reportEntry>[0];
const entry = (over: Partial<Input> = {}): FillReportEntry =>
  reportEntry({ label: "School", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "UNCW", ...over });

describe("sourceLine", () => {
  it.each<[Partial<Input>, string]>([
    [{}, "Your profile: School"],
    [{ label: "First Name", value: "Z" }, "Your profile: First name"],
    [{ source: "you" }, "You typed this"],
    [{ source: "past_answer", from: { typed: { company: "Acme", on: "2026-11-03" } } }, "You typed this on Acme, Nov 3, 2026"],
    [{ source: "ai", outcome: "AI_DRAFT" }, "Written by AI"],
    [{ source: "page" }, "Already on the page (the site filled it)"],
    [{ source: "page", value: "Raleigh", from: { site: { had: "Raleigh", mine: "Wilmington" } } }, "The site had Raleigh, your profile says Wilmington"],
    [{ source: "you", from: { earlier: true } }, "Already on the page (you typed it earlier)"],
    [{ label: "Gender", source: "eeo", value: "Female" }, "Your voluntary self-ID answers, not shown here"],
    [{ outcome: "NEEDS_YOU", source: "none" }, ""],
  ])("%o", (over, line) => expect(sourceLine(entry(over))).toBe(line));

  it("names the setup question, the closest match and the wording it was read as", () => {
    expect(sourceLine(entry({ label: "Are you legally authorized to work in the United States?", kind: "radio", source: "saved_answer", value: "Yes" })))
      .toMatch(/^Your saved answer: /);
    expect(sourceLine(entry({ source: "saved_answer", from: { closest: "Job board" } }))).toContain("Closest match to your saved answer “Job board”");
    expect(sourceLine(entry({ label: "Where did you study?", from: { readAs: "School" } }))).toContain("Read as: School");
  });

  it("works from job dates", () => {
    expect(sourceLine(entry({ label: "Years of experience", value: "1" }))).toBe("Worked out from your job dates");
  });

  it("reads a report written before receipts", () => {
    const [old] = fillReportEntriesSchema.parse([{ label: "School", kind: "text", required: true, outcome: "FILLED", source: "profile" }]);
    expect(sourceLine(old!)).toBe("Your profile: School");
    expect(needsCheck(old!)).toBe(false);
  });
});

describe("privacy", () => {
  it.each(["Gender", "Do you hold an active security clearance?", "Street address"])("keeps %s out of the source facts", (label) => {
    const e = entry({ label, source: "page", value: "SENTINEL-77", from: { site: { had: "SENTINEL-77", mine: "SENTINEL-88" }, closest: "SENTINEL-99" } });
    expect(JSON.stringify(e)).not.toMatch(/SENTINEL/);
  });
});

describe("what to check, and why", () => {
  it("groups AI, guesses, closest matches and differences", () => {
    for (const over of [{ outcome: "AI_FILLED", source: "ai" }, { intent: true }, { matched: "equivalence" }, { flag: "check" }, { from: { site: { had: "a", mine: "b" } } }] as Partial<Input>[]) {
      expect(needsCheck(entry(over))).toBe(true);
    }
    expect(needsCheck(entry())).toBe(false);
  });

  it("gives a route code and a likely reason", () => {
    expect([routeOf(entry()), defaultReason(entry())]).toEqual(["rule:school", "OUT_OF_DATE"]);
    expect([routeOf(entry({ source: "ai", outcome: "AI_DRAFT" })), defaultReason(entry({ matched: "equivalence" }))]).toEqual(["ai", "WRONG_CHOICE"]);
    expect(defaultReason(entry({ intent: true }))).toBe("MISREAD");
  });
});

describe("differsFromRule", () => {
  const f = { label: "City", kind: "text" };
  it("flags only a clear difference", () => {
    expect(differsFromRule(f, "Raleigh", { kind: "VALUE", value: "Wilmington" })).toBe("Wilmington");
    expect(differsFromRule(f, "wilmington", { kind: "VALUE", value: "Wilmington" })).toBeNull();
    expect(differsFromRule({ label: "Phone", kind: "tel" }, "+1 (910) 555-0188", { kind: "VALUE", value: "910-555-0188" })).toBeNull();
    expect(differsFromRule(f, "Raleigh", { kind: "SKIP" })).toBeNull();
  });
});

describe("withReceipt", () => {
  const past = [{ labelKey: "favourite colour", kind: "text", updatedAt: new Date("2026-11-03T10:00:00Z"), company: "Acme" }];
  it("records where a past answer was typed", () => {
    expect(withReceipt(entry({ label: "Favourite colour", source: "past_answer" }), { past }).from).toMatchObject({ typed: { company: "Acme", on: "2026-11-03" } });
  });
  it("marks a correction, and says why a corrected question was left", () => {
    expect(sourceLine(withReceipt(entry({ source: "past_answer" }), { corrected: "answer", past }))).toBe("Your correction");
    expect(withReceipt(entry({ outcome: "NEEDS_YOU", source: "none" }), { corrected: "ask", past }).note).toBe(ASK_NOTE);
  });
});
