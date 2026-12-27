/** "This is wrong" corrections outrank every other route, in all four fillers, for that wording only. */
import { describe, expect, it } from "vitest";
import { resumeDataSchema, commonAnswersSchema } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { applyCorrection, correctionKey, type Correction } from "@/domain/corrections";
import type { FillReportEntry } from "@/domain/fill-report";
import { findPrepared } from "@/domain/prepared";
import { createAshbyFiller } from "./ashby-filler";
import { createFakeAshbyPage, radioField, textField } from "./fake-ashby-page";
import { createFakeGreenhousePage } from "./fake-greenhouse-page";
import { createFakeLeverPage, type LeverFieldSpec } from "./fake-lever-page";
import { createFakeSite } from "./generic/fake-page";
import { createGenericFiller } from "./generic-filler";
import { createGreenhouseFiller } from "./greenhouse-filler";
import { createLeverFiller } from "./lever-filler";
import type { FillerContext, FormFiller, PageLike } from "./types";

const resume = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "z@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [], education: [], skills: [], certifications: [], projects: [],
});
const answers = buildCandidateAnswers(resume, {}, commonAnswersSchema.parse({ authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false }));

const AUTH = "Are you legally authorized to work in the United States?";
const TEAM = "Which team would you like?";
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 200, optionWaitMs: 20, settlePauseMs: 0, parsePauseMs: 0, stuckGraceMs: 20 };

const correction = (label: string, kind: string, over: Partial<Correction> = {}): Correction => ({
  id: label, labelKey: correctionKey(label), kind, effect: "ANSWER", values: ["No"], optionsHash: null, ...over,
});

async function run(filler: FormFiller, page: PageLike, jobUrl: string, list: Correction[], over: Partial<FillerContext> = {}) {
  const report: FillReportEntry[] = [];
  const reasons: string[] = [];
  const ctx: FillerContext = {
    page, jobUrl, signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "z@example.test", answers, resume: null },
    report: (e) => void report.push(e),
    corrected: (q) => applyCorrection(q, list),
    ...over,
  };
  for await (const step of filler.run(ctx)) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    reasons.push(step.reason);
    break;
  }
  const entry = (label: string) => report.find((e) => e.label.startsWith(label));
  return { report, reasons, entry };
}

/** One form per filler: a rule question (would say Yes) and one only a correction can answer. */
const forms = {
  greenhouse: () => {
    const fake = createFakeGreenhousePage([
      { selector: "#first_name", label: "First Name", kind: "text", required: true },
      { selector: "#auth", label: AUTH, kind: "select", required: true, options: ["Yes", "No"] },
      { selector: "#team", label: TEAM, kind: "select", required: true, options: ["Platform", "Growth"] },
    ]);
    return {
      filler: createGreenhouseFiller(fast), page: fake.page, url: "https://job-boards.greenhouse.io/acme/jobs/1", authKind: "select",
      auth: () => fake.values.get("#auth") ?? "", team: () => fake.values.get("#team") ?? "",
    };
  },
  lever: () => {
    const choice = (name: string, label: string, options: string[]): LeverFieldSpec => {
      const optionSelectors = options.map((o) => `input[name="${name}"][value="${o}"]`);
      return { selector: optionSelectors[0]!, name, label, kind: "radio", required: true, options, optionSelectors };
    };
    const fake = createFakeLeverPage([
      { selector: 'input[name="name"]', name: "name", label: "Full name✱", kind: "text", required: true },
      choice("cards[a][field0]", AUTH, ["Yes", "No"]),
      { selector: 'select[name="team"]', name: "team", label: TEAM, kind: "select", required: true, options: ["Platform", "Growth"] },
    ]);
    const picked = () => (["Yes", "No"].find((o) => fake.checked.has(`input[name="cards[a][field0]"][value="${o}"]`)) ?? "");
    return {
      filler: createLeverFiller(fast), page: fake.page, url: "https://jobs.lever.co/acme/1234", authKind: "radio",
      auth: picked, team: () => fake.values.get('select[name="team"]') ?? "",
    };
  },
  ashby: () => {
    const fake = createFakeAshbyPage([textField("Full Name", true, { id: "_systemfield_name" }), radioField(AUTH, ["Yes", "No"]), radioField(TEAM, ["Platform", "Growth"])]);
    const picked = (label: string) =>
      fake.question(label).querySelectorAll("input").filter((i) => i.checked).map((i) => fake.question(label).querySelector(`label[for="${i.attrs.id}"]`)?.textContent ?? "")[0] ?? "";
    return {
      filler: createAshbyFiller(fast), page: fake.page, url: "https://jobs.ashbyhq.com/acme/e32799d2-8ef8-4803-8189-c72514afa816", authKind: "radio",
      auth: () => picked(AUTH), team: () => picked(TEAM),
    };
  },
  generic: () => {
    const url = "https://careers.example.test/job/1";
    const site = createFakeSite({
      [url]: {
        fields: [
          { id: "g1", kind: "text", label: "First name", required: true },
          { id: "g2", kind: "radio", label: AUTH, options: ["Yes", "No"], required: true },
          { id: "g3", kind: "select", label: TEAM, options: ["Platform", "Growth"], required: true },
        ],
      },
    });
    return {
      filler: createGenericFiller({ ...fast, adapters: [] }), page: site.page, url, authKind: "radio",
      auth: () => site.values.get("g2") ?? "", team: () => site.values.get("g3") ?? "",
    };
  },
};

describe.each(Object.entries(forms))("corrections with the %s filler", (_name, make) => {
  it("without one, the rules answer", async () => {
    const f = make();
    await run(f.filler, f.page, f.url, []);
    expect(f.auth()).toBe("Yes");
    expect(f.team()).toBe("");
  });

  it("a corrected answer beats the rules and answers what they cannot", async () => {
    const f = make();
    const r = await run(f.filler, f.page, f.url, [correction(AUTH, f.authKind), correction(TEAM, "select", { values: ["Growth"] })]);
    expect(f.auth()).toBe("No");
    expect(f.team()).toBe("Growth");
    expect(r.reasons).toEqual(["FINAL_REVIEW"]);
  });

  it("beats a replayed answer", async () => {
    const f = make();
    await run(f.filler, f.page, f.url, [correction(AUTH, f.authKind)], {
      prepared: (q) => findPrepared(q, [{ labelKey: correctionKey(AUTH), kind: "radio", values: ["Yes"], origin: "you" }]),
    });
    expect(f.auth()).toBe("No");
  });

  it.each(["ASK", "BLANK"] as const)("%s keeps every route from it", async (effect) => {
    const f = make();
    const r = await run(f.filler, f.page, f.url, [correction(AUTH, f.authKind, { effect, values: [] })], {
      learned: { answers: [{ id: "l", labelKey: correctionKey(AUTH), kind: "radio", values: ["Yes"] }], used: () => {} },
    });
    expect(f.auth()).toBe("");
    expect(r.entry(AUTH)?.outcome).toBe("NEEDS_YOU");
    expect(r.reasons).toEqual(["UNKNOWN_FIELD"]);
  });

  it("speaks only for that wording", async () => {
    const f = make();
    await run(f.filler, f.page, f.url, [correction("Are you legally authorized to work in Canada?", f.authKind)]);
    expect(f.auth()).toBe("Yes");
  });
});
