import { describe, expect, it, vi } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createAshbyFiller } from "./ashby-filler";
import { createFakeAshbyPage, essay, resumeField, textField } from "./fake-ashby-page";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { createFakeLeverPage, type LeverFieldSpec } from "./fake-lever-page";
import { createGenericFiller } from "./generic-filler";
import { createFakeSite, type FakeField } from "./generic/fake-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import { createLeverFiller } from "./lever-filler";
import type { CoverLetterAnswer, CoverLetterSource, FillerContext, FormFiller, PageLike, StepResult } from "./types";

type Human = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

const resumeData: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [], education: [], skills: [], certifications: [], projects: [],
};
const answers = buildCandidateAnswers(resumeData, {});
const resume = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") };
const letter = { text: "Dear Hiring Team,\n\nLetter-sentinel.", file: { name: "Zelda_Quimby_Cover_Letter.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") }, aiUnread: false };
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 60, optionWaitMs: 10, stuckGraceMs: 20 };

const sourceOf = (answer: CoverLetterAnswer) => ({ forField: vi.fn(async () => answer), used: vi.fn(async () => undefined) }) satisfies CoverLetterSource;

/** Runs to the first handoff. */
async function toHandoff(filler: FormFiller, page: PageLike, jobUrl: string, coverLetter?: CoverLetterSource) {
  const report: FillReportEntry[] = [];
  const logged: string[] = [];
  const ctx: FillerContext = {
    page, jobUrl, signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers, resume },
    log: (event, data) => void logged.push(JSON.stringify({ event, ...data })),
    report: (e) => void report.push(e),
    ...(coverLetter ? { coverLetter } : {}),
  };
  const gen = filler.run(ctx);
  for (;;) {
    const r = await gen.next();
    if (r.done) throw new Error("no handoff");
    if (r.value.kind === "NEEDS_HUMAN") {
      expect(logged.join()).not.toContain("Letter-sentinel");
      return { step: r.value as Human, report, cover: report.filter((e) => /cover letter/i.test(e.label)) };
    }
  }
}

const greenhouse = (kind: "file" | "textarea", required: boolean): FakeFieldSpec[] => [
  { selector: "#first_name", label: "First Name *", kind: "text", required: true },
  { selector: "#resume", label: "Resume/CV", kind: "file", required: true },
  { selector: "#cover_letter", label: "Cover Letter", kind, required },
];
const gh = async (kind: "file" | "textarea", required: boolean, source?: CoverLetterSource) => {
  const fake = createFakeGreenhousePage(greenhouse(kind, required));
  const out = await toHandoff(createGreenhouseFiller(fast), fake.page, "https://job-boards.greenhouse.io/acme/jobs/1", source);
  return { ...out, fake, onCover: fake.actions.filter((a) => a.selector === "#cover_letter") };
};

describe("Greenhouse", () => {
  it.each(["file", "textarea"] as const)("puts an approved letter in the %s field with one write and no click", async (kind) => {
    const source = sourceOf({ kind: "USE", letter });
    const out = await gh(kind, false, source);
    expect(out.onCover).toHaveLength(1);
    expect(["fill", "setInputFiles"]).toContain(out.onCover[0]!.type);
    expect(out.cover).toMatchObject([{ outcome: "FILLED", source: "profile" }]);
    expect(source.used).toHaveBeenCalledWith(true);
  });
  it("hands a required field without an approved letter to the user, then takes it when approved", async () => {
    const out = await gh("file", true, sourceOf({ kind: "MISSING" }));
    expect(out.step.reason).toBe("UNKNOWN_FIELD");
    expect(out.step.detail).toContain("Cover letter needed — review the draft.");
    expect(out.onCover).toHaveLength(0);
    expect((await out.step.setCoverLetter!(letter)).status).toBe("REPLACED");
    expect(out.fake.actions.filter((a) => a.selector === "#cover_letter").map((a) => a.type)).toEqual(["setInputFiles"]);
  });
  it("skips an optional field, and is unchanged when cover letters are off", async () => {
    const skipped = await gh("file", false, sourceOf({ kind: "SKIP" }));
    expect(skipped.step.reason).toBe("FINAL_REVIEW");
    expect(skipped.cover).toMatchObject([{ outcome: "SKIPPED" }]);
    const off = await gh("file", false);
    expect(off.onCover).toHaveLength(0);
    expect(off.step.setCoverLetter).toBeUndefined();
  });
});

describe("Ashby", () => {
  it("finds the cover letter essay", async () => {
    const source = sourceOf({ kind: "USE", letter });
    const fake = createFakeAshbyPage([textField("Name", true), resumeField(), essay("Cover Letter", false)]);
    const out = await toHandoff(createAshbyFiller(fast), fake.page, "https://jobs.ashbyhq.com/acme/1", source);
    expect(source.forField).toHaveBeenCalledTimes(1);
    expect(out.cover.at(-1)).toMatchObject({ outcome: "FILLED" });
  });
});

describe("Lever", () => {
  it("finds the cover letter textarea", async () => {
    const source = sourceOf({ kind: "USE", letter });
    const specs: LeverFieldSpec[] = [
      { selector: 'input[name="resume"]', name: "resume", label: "Resume/CV✱", kind: "file", required: true },
      { selector: 'textarea[name="comments"]', name: "comments", label: "Cover letter", kind: "textarea", required: false },
    ];
    const fake = createFakeLeverPage(specs);
    const out = await toHandoff(createLeverFiller(fast), fake.page, "https://jobs.lever.co/acme/1", source);
    expect(source.forField).toHaveBeenCalledTimes(1);
    expect(out.cover.at(-1)).toMatchObject({ outcome: "FILLED" });
  });
});

describe("agent loop", () => {
  it.each(["file", "textarea"] as const)("fills a %s cover letter field once", async (kind) => {
    const source = sourceOf({ kind: "USE", letter });
    const fields: FakeField[] = [
      { id: "g1", kind: "text", label: "First name", required: true },
      { id: "c1", kind, label: "Cover Letter", required: true },
    ];
    const site = createFakeSite({ "https://careers.example.test/apply": { fields } });
    const out = await toHandoff(createGenericFiller({ ...fast, settlePauseMs: 0, parsePauseMs: 0, adapters: [] }), site.page, "https://careers.example.test/apply", source);
    expect(source.forField).toHaveBeenCalledTimes(1);
    expect(out.cover.at(-1)).toMatchObject({ outcome: "FILLED" });
  });
});
