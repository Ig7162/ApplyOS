import { describe, expect, it } from "vitest";
import { answerableHere, blockedHere, buildQuestions, consentTick, indexFromSearch, mergeQuestions, nextJob, openCount, startIndex } from "./ask-flow";
import { reportEntry } from "./fill-report";
import { inlineFix } from "./inline-fix";
import { cropAllowed } from "./question-crops";

const open = (label: string, kind = "text", options?: string[]) => reportEntry({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", options });
const CONSENT = "I have read the Privacy Notice and agree to the processing of my data.";

describe("consentTick", () => {
  it("offers a lone required box with its whole wording, however long", () => {
    expect(consentTick(open(CONSENT, "checkbox"))).toEqual({ wording: CONSENT });
    const long = `I understand that ${"the company will keep my details on file. ".repeat(12)}I agree.`;
    const entry = open(long, "checkbox");
    expect(entry.label.endsWith("…")).toBe(true);
    expect(consentTick(entry)).toEqual({ wording: long });
  });

  it("never for arbitration, background check, signature, self-ID, cut or repeated wording", () => {
    for (const label of [
      "I agree to the Mutual Arbitration Agreement",
      "I consent to a background check",
      "I authorize a consumer report",
      "I agree my typed name is my electronic signature",
      "By ticking I e-sign this application",
      "I waive my right to a jury trial",
      "I accept the non-compete",
      "I consent to the processing of my voluntary self-identification survey responses",
      "I am not a protected veteran",
      "Please tick: I am not a robot",
    ]) expect(consentTick(open(label, "checkbox")), label).toBeNull();
    expect(consentTick(open("x".repeat(2100), "checkbox"))).toBeNull();
    const twin = open(CONSENT, "checkbox");
    expect(consentTick(twin, [twin, { ...twin }])).toBeNull();
    expect(consentTick({ ...twin, required: false })).toBeNull();
    expect(consentTick(open(CONSENT, "text"))).toBeNull();
    expect(consentTick({ ...twin, outcome: "FILLED", source: "you" })).toBeNull();
  });

  it("does not widen inline fixes: grouping, learning and the AI still never see a lone box", () => {
    expect(inlineFix(open(CONSENT, "checkbox"))).toBeNull();
  });
});

describe("buildQuestions", () => {
  const entries = [
    open("Are you authorized to work in the US?", "radio", ["Yes", "No"]),
    open("Pick tools", "checkboxes", ["Git", "Docker"]),
    open("How many projects have you shipped?", "text"),
    open(CONSENT, "checkbox"),
    open("Signature", "text"),
    reportEntry({ label: "Optional", kind: "text", required: false, outcome: "NEEDS_YOU", source: "none" }),
    reportEntry({ label: "Name", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "Alex" }),
    reportEntry({ label: "Team", kind: "select", required: true, outcome: "FILLED", source: "you", value: "Web", options: ["Web", "Infra"] }),
  ];

  it("lists required fields left or answered by the user, with the right control", () => {
    const qs = buildQuestions(entries, { prepared: false });
    expect(qs.map((q) => [q.label.slice(0, 12), q.status, q.control.type])).toEqual([
      ["Are you auth", "open", "buttons"], ["Pick tools", "open", "multi"], ["How many pro", "open", "input"],
      ["I have read ", "open", "consent"], ["Signature", "open", "blocked"], ["Team", "saved", "buttons"],
    ]);
    expect(qs[2]?.control).toMatchObject({ numeric: true });
    expect(qs[5]?.value).toEqual(["Web"]);
    expect(startIndex(qs)).toBe(0);
    expect(openCount(qs)).toBe(5);
  });

  it("sends a prepared application's consent to the live form, and hides everything in demo mode", () => {
    expect(buildQuestions(entries, { prepared: true })[3]?.control.type).toBe("blocked");
    expect(buildQuestions(entries, { prepared: false, demo: true }).every((q) => q.control.type === "blocked" && q.value.length === 0)).toBe(true);
    expect(answerableHere(entries)).toBe(true);
    expect(answerableHere([open("Signature", "text")])).toBe(false);
  });

  it("says why in plain words and where to go", () => {
    expect(blockedHere(open("Signature")).link?.href).toBe("/setup/permissions");
    expect(blockedHere(open("Gender", "select")).why).toMatch(/Self-identification/);
    expect(blockedHere(open("Enter the CAPTCHA")).why).toMatch(/Only you/);
    expect(blockedHere(open("Social Security Number")).why).toMatch(/never here/);
  });
});

describe("moving through", () => {
  const q = (label: string) => buildQuestions([open(label)], { prepared: false })[0]!;

  it("keeps the order when the page is read again, marking what left the list", () => {
    const shown = [{ ...q("A"), crop: "/one" }, q("B")];
    const next = mergeQuestions(shown, [q("C"), { ...q("A"), crop: "/two" }]);
    expect(next.map((x) => [x.label, x.status, x.crop])).toEqual([["A", "open", "/one"], ["B", "saved", undefined], ["C", "open", undefined]]);
  });

  it("reads the position from the address and finds the next job", () => {
    expect(indexFromSearch("?q=2", 0, 3)).toBe(1);
    expect(indexFromSearch("?q=99", 0, 3)).toBe(3);
    expect(indexFromSearch("?q=x", 2, 3)).toBe(2);
    expect(nextJob(["a", "b", "c"], "b")).toBe("c");
    expect(nextJob(["a", "b"], "b")).toBe("a");
    expect(nextJob(["a"], "a")).toBeNull();
    expect(nextJob(["a"], "z")).toBe("a");
  });
});

describe("cropAllowed", () => {
  it("never pictures self-ID, secrets, ID numbers, CAPTCHA or sign-in", () => {
    expect(cropAllowed(open("Preferred team", "select"))).toBe(true);
    for (const label of ["Gender", "Race / Ethnicity", "Password", "Social Security Number", "Passport number", "Enter the CAPTCHA", "Verification code", "Sign in to continue", "Date of birth"]) {
      expect(cropAllowed(open(label)), label).toBe(false);
    }
    expect(cropAllowed({ ...open("Team"), outcome: "FILLED" })).toBe(false);
  });
});
