import { describe, expect, it } from "vitest";
import { autoSubmitSettingsSchema, evaluateAutoSubmit, gateReasons, isBlockedCompany, onlyTheUserCanFix, type GateInput, type GatePage, REASON_NOT_PROVEN } from "./auto-submit-gate";
import { replayMayAutoSubmit } from "./prepared";
import type { FillReportEntry } from "./fill-report";

const entry = (over: Partial<FillReportEntry>): FillReportEntry => ({ label: "Name", kind: "text", required: true, outcome: "FILLED", source: "profile", ...over });
const resume = entry({ label: "Resume", kind: "file" });
const page: GatePage = { captcha: false, loginWall: false, validationErrors: false, expectFields: true, fields: [{ label: "Name", required: true, filled: true }] };
const base: GateInput = {
  settings: { enabled: true, dailyCap: 10, allowAiEssays: true, blockedCompanies: [] },
  entries: [entry({}), resume],
  page,
  company: "Acme",
  urls: ["https://job-boards.greenhouse.io/acme/jobs/1"],
  submittedToday: 0,
  humanTouched: false,
  alreadyPressed: false,
  eeoConsented: false, proven: true,
};
const withEntries = (...more: FillReportEntry[]): Partial<GateInput> => ({ entries: [resume, ...more] });

describe("gate", () => {
  it("passes a clean form once the second check passed", () => {
    expect(evaluateAutoSubmit(base, { status: "passed" })).toEqual({ ok: true });
  });

  it("holds an unread tailored resume, as something only the user can fix", () => {
    const reasons = gateReasons({ ...base, unreadResume: true });
    expect(reasons).toEqual(["Read the tailored resume first"]);
    expect(onlyTheUserCanFix(reasons)).toBe(true);
    expect(replayMayAutoSubmit({ humanTouched: false, answers: [], notes: reasons })).toBe(true);
  });

  it.each<[string, Partial<GateInput>, RegExp]>([
    ["flagged to check", withEntries(entry({ label: "Team", source: "ai", outcome: "AI_FILLED", flag: "check" })), /Check these: Team/],
    ["setting off", { settings: { ...base.settings, enabled: false } }, /is off/],
    ["pressed before", { alreadyPressed: true }, /already pressed Submit/],
    ["human touched", { humanTouched: true }, /You helped/],
    ["LinkedIn", { urls: ["https://www.linkedin.com/jobs/view/1"] }, /LinkedIn and Indeed/],
    ["Indeed", { urls: ["https://uk.indeed.com/viewjob?jk=1"] }, /LinkedIn and Indeed/],
    ["blocked", { settings: { ...base.settings, blockedCompanies: ["acme"] } }, /blocked list/],
    ["cap", { submittedToday: 10 }, /limit of 10/],
    ["captcha", { page: { ...page, captcha: true } }, /CAPTCHA/],
    ["login wall", { page: { ...page, loginWall: true } }, /sign-in/],
    ["validation", { page: { ...page, validationErrors: true } }, /validation error/],
    ["unreadable form", { page: { ...page, fields: null } }, /re-read/],
    ["empty re-read", { page: { ...page, fields: [] } }, /re-read/],
    ["required left to the user", withEntries(entry({ label: "Why us", outcome: "NEEDS_YOU" })), /Required fields.*Why us/],
    ["required failed (degraded)", withEntries(entry({ label: "School", outcome: "FAILED" })), /Required fields.*School/],
    ["required skipped", withEntries(entry({ label: "City", outcome: "SKIPPED" })), /Required fields.*City/],
    ["required empty on the page", { page: { ...page, fields: [{ label: "Visa", required: true, filled: false }] } }, /Required fields.*Visa/],
    ["AI choice, medium", withEntries(entry({ label: "Level", outcome: "AI_FILLED", source: "ai", confidence: "medium" })), /wasn't sure.*Level/],
    ["AI choice, unknown confidence", withEntries(entry({ label: "Level", outcome: "AI_FILLED", source: "ai" })), /wasn't sure/],
    [
      "essays off",
      { settings: { ...base.settings, allowAiEssays: false }, ...withEntries(entry({ label: "Essay", outcome: "AI_DRAFT", source: "ai" })) },
      /AI-written.*Essay/,
    ],
    ["self-ID without consent", withEntries(entry({ label: "Gender", source: "eeo" })), /Self-ID/],
    ["self-ID from the AI", { eeoConsented: true, proven: true, ...withEntries(entry({ label: "Veteran status", outcome: "AI_FILLED", source: "ai", confidence: "high" })) }, /Self-ID/],
    ["no resume", { entries: [entry({})] }, /resume upload/],
    ["resume only prefilled by the page", { entries: [entry({ label: "Resume", kind: "file", source: "page" })] }, /resume upload/],
  ])("refuses: %s", (_name, over, reason) => {
    const result = evaluateAutoSubmit({ ...base, ...over }, { status: "passed" });
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.reasons.join("; ")).toMatch(reason);
  });

  it("allows high-confidence choices, permitted essays, consented self-ID and optional gaps", () => {
    const input = {
      ...base,
      eeoConsented: true, proven: true,
      ...withEntries(
        entry({ label: "Level", outcome: "AI_FILLED", source: "ai", confidence: "high" }),
        entry({ label: "Essay", outcome: "AI_DRAFT", source: "ai" }),
        entry({ label: "Gender", source: "eeo" }),
        entry({ label: "Website", required: false, outcome: "SKIPPED" }),
      ),
    };
    expect(gateReasons(input)).toEqual([]);
  });

  it("refuses when the second check failed or could not run", () => {
    expect(evaluateAutoSubmit(base, { status: "unavailable" })).toEqual({ ok: false, reasons: ["Couldn't double-check the answers"] });
    expect(evaluateAutoSubmit(base, { status: "failed", labels: ["School"] })).toEqual({ ok: false, reasons: ["The double-check flagged: School"] });
  });
});

describe("blocked companies", () => {
  it("matches the name, the board slug and the company's own host", () => {
    expect(isBlockedCompany(["acme"], "Acme, Inc.", [])).toBe(true);
    expect(isBlockedCompany(["acme corp"], "ACME", [])).toBe(true);
    expect(isBlockedCompany(["initech"], "Unknown", ["https://jobs.lever.co/initech/123"])).toBe(true);
    expect(isBlockedCompany(["initech"], "Unknown", ["https://job-boards.greenhouse.io/embed/job_app?for=initech&token=1"])).toBe(true);
    expect(isBlockedCompany(["initech"], "Unknown", ["https://careers.initech.com/?gh_jid=1"])).toBe(true);
    expect(isBlockedCompany(["ace"], "Acme", ["https://jobs.lever.co/acme/1"])).toBe(false);
    expect(isBlockedCompany(["jobs", "com", ""], "Acme", ["https://jobs.lever.co/acme/1"])).toBe(false);
  });

  it("validates settings", () => {
    const ok = autoSubmitSettingsSchema.parse({ enabled: true, dailyCap: "5", allowAiEssays: false, blockedCompanies: [" Acme ", "acme", ""] });
    expect(ok).toEqual({ enabled: true, dailyCap: 5, allowAiEssays: false, blockedCompanies: ["acme"] });
    for (const dailyCap of [0, 51]) expect(() => autoSubmitSettingsSchema.parse({ ...ok, dailyCap })).toThrow();
    expect(() => autoSubmitSettingsSchema.parse({ ...ok, blockedCompanies: Array.from({ length: 101 }, (_, i) => `c${i}`) })).toThrow();
  });
});

describe("inferred answers", () => {
  it("holds answers reached through intent or equivalence for review", async () => {
    const { gateReasons } = await import("./auto-submit-gate");
    const base = { kind: "select", required: true, outcome: "FILLED", source: "profile" } as const;
    const entries = [
      { ...base, label: "Resume", kind: "file" as const },
      { ...base, label: "Ever worked for Alphabet?", intent: true },
      { ...base, label: "Willing to relocate?", matched: "equivalence" as const },
    ];
    const reasons = gateReasons({
      settings: { enabled: true, dailyCap: 10, allowAiEssays: false, blockedCompanies: [] },
      entries, page: { requiredEmpty: [], captcha: false, login: false, validationErrors: [] },
      urls: ["https://boards.greenhouse.io/x/jobs/1"], company: "X", submittedToday: 0,
      alreadyPressed: false, humanTouched: false, eeoConsented: false, proven: true,
    } as unknown as Parameters<typeof gateReasons>[0]);
    expect(reasons.some((r) => r.includes("Ever worked for Alphabet?") && r.includes("Willing to relocate?"))).toBe(true);
  });
});

describe("agreements that bind", () => {
  const ack = (label: string) => ({ label, kind: "checkbox", required: true, outcome: "AUTO_ACK" as const, source: "saved_answer" as const });
  const reasons = (entries: ReturnType<typeof ack>[], extra: { label: string; kind: string; required: boolean; outcome: "AI_FILLED"; source: "ai" }[] = []) =>
    gateReasons({
      settings: { enabled: true, dailyCap: 10, allowAiEssays: true, blockedCompanies: [] },
      entries: [...entries, ...extra],
      page: { captcha: false, loginWall: false, validationErrors: false, fields: [], expectFields: false },
      company: "Acme", urls: [], submittedToday: 0, humanTouched: false, alreadyPressed: false, eeoConsented: false, proven: true,
    }).filter((r) => r !== "The resume upload wasn't confirmed");

  it("leaves a signature or an arbitration agreement for the user to submit", () => {
    expect(reasons([ack("Signature")])).toEqual(["Your typed signature is on this form, so submitting it is yours"]);
    expect(reasons([ack("I agree to the arbitration agreement")])[0]).toContain("arbitration");
  });

  it("holds a truth certification only when AI wrote an answer", () => {
    const certify = ack("I certify the information is true and complete");
    expect(reasons([certify])).toEqual([]);
    expect(reasons([certify], [{ label: "Why us?", kind: "text", required: true, outcome: "AI_FILLED", source: "ai" }]).some((r) => r.startsWith("It certifies"))).toBe(true);
    expect(reasons([ack("I acknowledge the privacy notice")])).toEqual([]);
  });
});

describe("proof", () => {
  it("never submits a form without a full proof, and does not park on that alone", () => {
    const reasons = gateReasons({ ...base, proven: false });
    expect(reasons).toEqual([REASON_NOT_PROVEN]);
    expect(onlyTheUserCanFix(reasons)).toBe(false);
  });
});
