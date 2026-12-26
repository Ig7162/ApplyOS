import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { fillReportEntrySchema, type FillReportEntry } from "@/domain/fill-report";
import { createAiRuntime } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch } from "../ai/test-fakes";
import { createAshbyFiller } from "./ashby-filler";
import { createFakeAshbyPage, essay, radioField, resumeField, textField } from "./fake-ashby-page";
import { createFakeGreenhousePage } from "./fake-greenhouse-page";
import { createFakeLeverPage } from "./fake-lever-page";
import { createGreenhouseFiller } from "./greenhouse-filler";
import { createLeverFiller } from "./lever-filler";
import type { FillerContext, FormFiller, PageLike } from "./types";

const resumeData: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [], education: [], skills: [], certifications: [], projects: [],
};
const answers = buildCandidateAnswers(resumeData, {});
const DRAFT = "I like building careful tools.";
const eeo = { gender: "female", raceEthnicity: ["White"], hispanicLatino: false, veteranStatus: "protected veteran", disabilityStatus: "DECLINE" };
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 100, optionWaitMs: 20, settlePauseMs: 0, parsePauseMs: 0 };

function ai() {
  const f = fakeFetch(() => completion(JSON.stringify({ answer: DRAFT, confidence: "high", usedFacts: [] })));
  const runtime = createAiRuntime(aiEnv(), { fetch: f.fetch, redis: fakeCounters(), clock: fakeClock() });
  if (!runtime) throw new Error("no runtime");
  return runtime.createSession("u1", buildAiContext({ resume: resumeData, answers, job: { company: "Acme", title: "Engineer" } }), knownFacts(answers));
}

async function collect(filler: FormFiller, page: PageLike, jobUrl: string): Promise<Map<string, FillReportEntry>> {
  const entries: FillReportEntry[] = [];
  const ctx: FillerContext = {
    page, jobUrl, signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers, resume: { name: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") } },
    eeo, ai: ai(), report: (e) => void entries.push(e),
  };
  for await (const step of filler.run(ctx)) if (step.kind === "NEEDS_HUMAN" && step.reason === "FINAL_REVIEW") break;
  for (const e of entries) expect(fillReportEntrySchema.safeParse(e).success).toBe(true);
  const byLabel = new Map(entries.map((e) => [e.label, e]));
  expect(byLabel.size).toBe(entries.length); // one entry per field
  expect(JSON.stringify(entries)).not.toContain("zelda.q@example.test");
  expect(JSON.stringify(entries)).not.toContain("555-0188");
  return byLabel;
}

const WHY = "Why do you want to work at Acme?";

describe("review entries from the fillers", () => {
  it("greenhouse", async () => {
    const fake = createFakeGreenhousePage([
      { selector: "#first_name", label: "First Name *", kind: "text", required: true },
      { selector: "#email", label: "Email *", kind: "email", required: true },
      { selector: "#phone", label: "Phone", kind: "tel", required: false },
      { selector: "#resume", label: "Resume/CV", kind: "file", required: true },
      { selector: "#q_why", label: WHY, kind: "textarea", required: true },
      { selector: "#q_opt", label: "Anything else?", kind: "textarea", required: false },
      { selector: "#q_gender", label: "Gender", kind: "select", required: false, options: ["Male", "Female"], eeoSection: true },
    ]);
    const got = await collect(createGreenhouseFiller(fast), fake.page, "https://job-boards.greenhouse.io/acme/jobs/1");
    expect(got.get("First Name *")).toMatchObject({ outcome: "FILLED", source: "profile", value: "Zelda" });
    expect(got.get("Email *")?.value).toBe("z***@example.test");
    expect(got.get("Phone")?.value).toBe("***0188");
    expect(got.get("Resume/CV")?.value).toBe("r.pdf");
    expect(got.get(WHY)).toMatchObject({ outcome: "AI_DRAFT", source: "ai", value: DRAFT });
    expect(got.get("Anything else?")).toMatchObject({ outcome: "SKIPPED", source: "none" });
    expect(got.get("Gender")).toMatchObject({ source: "eeo" });
    expect(got.get("Gender")).not.toHaveProperty("value");
  });

  it("lever", async () => {
    const fake = createFakeLeverPage(
      [
        { selector: 'input[name="name"]', name: "name", label: "Full name✱", kind: "text", required: true },
        { selector: 'input[name="email"]', name: "email", label: "Email✱", kind: "email", required: true },
        { selector: 'textarea[name="why"]', name: "why", label: WHY, kind: "textarea", required: true },
        { selector: 'input[name="clear"]', name: "clear", label: "Security clearance level", kind: "text", required: true },
        { selector: 'select[name="eeo[gender]"]', name: "eeo[gender]", label: "Gender", kind: "select", required: false, options: ["Male", "Female"] },
      ],
      {},
    );
    const got = await collect(createLeverFiller(fast), fake.page, "https://jobs.lever.co/acme/1");
    expect(got.get("Full name")).toMatchObject({ outcome: "FILLED", value: "Zelda Quimby" });
    expect(got.get("Email")?.value).toBe("z***@example.test");
    expect(got.get(WHY)).toMatchObject({ outcome: "AI_DRAFT", value: DRAFT });
    expect(got.get("Security clearance level")).toMatchObject({ outcome: "NEEDS_YOU", required: true });
    expect(got.get("Gender")).toMatchObject({ source: "eeo" });
    expect(got.get("Gender")).not.toHaveProperty("value");
  });

  it("ashby", async () => {
    const fake = createFakeAshbyPage(
      [
        textField("Full Name", true, { id: "_systemfield_name" }),
        textField("Email", true, { id: "_systemfield_email", type: "email" }),
        resumeField(),
        essay(WHY, true),
        textField("Favorite color", false),
        radioField("Gender", ["Male", "Female"], false),
      ],
      {},
    );
    const got = await collect(createAshbyFiller(fast), fake.page, "https://jobs.ashbyhq.com/acme/1");
    expect(got.get("Full Name")).toMatchObject({ outcome: "FILLED", value: "Zelda Quimby" });
    expect(got.get("Email")?.value).toBe("z***@example.test");
    expect(got.get("Resume")?.value).toBe("r.pdf");
    expect(got.get(WHY)).toMatchObject({ outcome: "AI_DRAFT", value: DRAFT });
    expect(got.get("Favorite color")).toMatchObject({ outcome: "AI_DRAFT" });
    expect(got.get("Gender")).toMatchObject({ source: "eeo" });
    expect(got.get("Gender")).not.toHaveProperty("value");
  });
});
