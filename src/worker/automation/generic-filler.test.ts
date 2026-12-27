import { describe, expect, it } from "vitest";
import { UNKNOWN_ABOUT_YOU } from "@/domain/fill-report";
import { resumeDataSchema, type ResumeData } from "@/db/types";
import { buildAiContext, knownFacts } from "@/domain/ai-answer";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { createAiRuntime, type AiSession } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch, type SentRequest } from "../ai/test-fakes";
import { FormNotFoundError, withAgentFallback } from "./form-not-found";
import { createGenericFiller } from "./generic-filler";
import { mayClick, type Target } from "./generic/actions";
import { createFakeSite, type FakeField, type FakeSite } from "./generic/fake-page";
import { accountSite, isFixtureUrl } from "./generic/urls";
import type { FillerContext, FormFiller, StepResult } from "./types";

type Human = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

const resumeData: ResumeData = resumeDataSchema.parse({
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Acme Widgets", title: "Intern", startDate: "2026-06", endDate: null, highlights: ["Built CI"] }],
  education: [],
  skills: [],
  certifications: [],
  projects: [],
});
const answers = buildCandidateAnswers(resumeData, { workAuthorization: "US citizen", requiresSponsorship: false });
const eeo = { gender: "Gender-sentinel", raceEthnicity: ["Race-sentinel"], veteranStatus: "veteran-sentinel", disabilityStatus: "dis-sentinel", hispanicLatino: false as const };
const resume = { name: "zelda.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") };

const JOB = "https://careers.example.test/job/1";
const FORM = "https://careers.example.test/apply";
const basics: FakeField[] = [
  { id: "g1", kind: "text", label: "First name", required: true },
  { id: "g2", kind: "email", label: "Email", required: true },
];
const fast = { sleep: async () => undefined, pollMs: 5, formWaitMs: 10, settlePauseMs: 0, parsePauseMs: 0, fieldTimeoutMs: 200, optionWaitMs: 10 };

type Element = { aid: string; kind: string; label: string };
const pageOf = (req: SentRequest) => (JSON.parse(req.body.messages[1]?.content.replace(/^DATA:\n/, "") ?? "{}") as { page: { elements: Element[] } }).page;
const reply = (actions: unknown[], page_state = "form") => completion(JSON.stringify({ actions, page_state, done: true }));

function model(pick: string, draft = "I built CI at Acme Widgets.") {
  return (req: SentRequest) =>
    reply(pageOf(req).elements.map((e) => (e.kind === "textarea" ? { type: "fill", aid: e.aid, value: draft } : { type: "select", aid: e.aid, value: pick })));
}

function makeAi(handler: Parameters<typeof fakeFetch>[0]): { ai: AiSession; sent: SentRequest[] } {
  const f = fakeFetch(handler);
  const runtime = createAiRuntime(aiEnv(), { fetch: f.fetch, redis: fakeCounters(), clock: fakeClock() });
  if (!runtime) throw new Error("no runtime");
  return { ai: runtime.createSession("u1", buildAiContext({ resume: resumeData, answers, job: { company: "Acme", title: "Engineer" } }), knownFacts(answers)), sent: f.sent };
}

interface RunOptions {
  adapters?: FormFiller[];
  ai?: AiSession;
  eeo?: typeof eeo;
  answers?: typeof answers;
  prepared?: FillerContext["prepared"];
  /** What the "human" does at each handoff. */
  onHuman?: (step: Human, n: number) => void;
  /** Stop watching here (a final review always stops). */
  stop?: (step: Human) => boolean;
}

async function run(site: ReturnType<typeof createFakeSite>, jobUrl: string, opts: RunOptions = {}) {
  const events: string[] = [];
  const report: FillReportEntry[] = [];
  const ctx: FillerContext = {
    page: site.page,
    jobUrl,
    signal: new AbortController().signal,
    profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: opts.answers ?? answers, resume },
    log: (event, data) => void events.push(JSON.stringify({ event, ...data })),
    report: (entry) => void report.push(entry),
    ...(opts.ai ? { ai: opts.ai } : {}),
    ...(opts.eeo ? { eeo: opts.eeo } : {}),
    ...(opts.prepared ? { prepared: opts.prepared } : {}),
  };
  const handoffs: Human[] = [];
  for await (const step of createGenericFiller({ ...fast, adapters: opts.adapters ?? [] }).run(ctx)) {
    if (step.kind !== "NEEDS_HUMAN") continue;
    handoffs.push(step);
    if (step.reason === "FINAL_REVIEW" || opts.stop?.(step)) break;
    opts.onHuman?.(step, handoffs.length);
  }
  return { handoffs, reasons: handoffs.map((h) => h.reason), events, logged: events.join("\n"), report };
}

const fieldLog = (events: string[], label: string) =>
  events.map((e) => JSON.parse(e) as Record<string, unknown>).find((e) => e.event === "generic.field" && e.label === label);

describe("generic filler", () => {
  it("falls back to the rule's answer when a replayed value will not go in", async () => {
    const site = createFakeSite({ [JOB]: { fields: [{ ...basics[0]!, rejects: "Zed" }, ...basics.slice(1)] } });
    await run(site, JOB, { prepared: (q) => (/first name/i.test(q.label) ? { id: "a", values: ["Zed"], origin: "you" } as never : null) });
    expect(site.values.get("g1")).toBe("Zelda");
  });

  it("fills every kind of control, uploads the resume and stops at final review", async () => {
    const site = createFakeSite({
      [JOB]: {
        fields: [
          ...basics,
          { id: "g3", kind: "select", label: "Country", options: ["Canada", "United States"], required: true },
          { id: "g4", kind: "radio", label: "Are you legally authorized to work in the United States?", options: ["Yes", "No"], required: true },
          { id: "g5", kind: "yesno", label: "Do you require visa sponsorship?", options: ["Yes", "No"], required: true },
          { id: "g6", kind: "combobox", label: "Location (City)", options: ["Wilmington, North Carolina, United States"], required: true },
          { id: "g7", kind: "file", label: "Resume/CV", required: true },
          { id: "g8", kind: "file", label: "Cover letter" },
        ],
      },
    });
    const { reasons, events, logged, report } = await run(site, JOB);
    expect(reasons).toEqual(["FINAL_REVIEW"]);
    expect(Object.fromEntries(site.values)).toMatchObject({ g1: "Zelda", g2: "zelda@example.test", g3: "United States", g4: "Yes", g5: "No", g6: "Wilmington, North Carolina, United States" });
    expect([...site.files.keys()]).toEqual(["g7"]);
    expect(site.actions.filter((a) => a.type === "press").map((a) => a.detail).every((k) => k === "ControlOrMeta+a" || k === "Backspace")).toBe(true);
    expect(fieldLog(events, "First name")).toMatchObject({ outcome: "FILLED", source: "rules", filled: true });
    expect(fieldLog(events, "Cover letter")).toMatchObject({ outcome: "SKIPPED" });
    expect(report).toHaveLength(8);
    for (const secret of ["zelda", "Zelda", "910"]) expect(logged).not.toContain(secret);
  });

  it("collects unknown required fields into one handoff that resolves once they are filled", async () => {
    const site = createFakeSite({
      [JOB]: { fields: [...basics, { id: "g3", kind: "text", label: "Favourite colour", required: true }, { id: "g4", kind: "checkbox", label: "I agree to the terms", required: true }] },
    });
    let resolved: boolean[] = [];
    const { reasons } = await run(site, JOB, {
      onHuman: (step) => {
        resolved = [];
        void step.isResolved(site.page).then((r) => resolved.push(r));
      },
    });
    expect(reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(resolved).toEqual([false]);
    expect(site.values.has("g4")).toBe(false);
  });

  it("never gives the candidate's details to a reference field, or a keyword rule an essay", async () => {
    const site = createFakeSite({
      [JOB]: { fields: [...basics, { id: "g3", kind: "email", label: "Reference email" }, { id: "g4", kind: "textarea", label: "Why this university or school?" }] },
    });
    await run(site, JOB);
    expect(site.values.has("g3")).toBe(false);
    expect(site.values.has("g4")).toBe(false);
  });

  it("overwrites a resume parser's guess, but not what the site already had", async () => {
    const site = createFakeSite({
      [JOB]: {
        fields: [{ id: "g0", kind: "file", label: "Resume" }, ...basics, { id: "g9", kind: "text", label: "Last name", value: "Preset" }],
        prefill: { g1: "ZELDAQ" },
      },
    });
    await run(site, JOB);
    expect(site.values.get("g1")).toBe("Zelda");
    expect(site.actions.some((a) => a.type === "fill" && a.target === "Last name")).toBe(false);
  });

  it("fills fields an answer reveals", async () => {
    const site = createFakeSite({ [JOB]: { fields: [...basics, { id: "g3", kind: "text", label: "Last name", revealedBy: "g1" }] } });
    await run(site, JOB);
    expect(site.values.get("g3")).toBe("Quimby");
  });

  it("walks a three-page form by pressing Next and never clicks Submit", async () => {
    const page2 = `${FORM}/2`;
    const page3 = `${FORM}/3`;
    const site = createFakeSite({
      [FORM]: { fields: basics, next: { text: "Next", to: page2 } },
      [page2]: { fields: [{ id: "g5", kind: "text", label: "Last name", required: true }], next: { text: "Save and continue", to: page3 } },
      [page3]: { reviewPage: true, buttons: [{ aid: "c9", text: "Submit application", type: "submit" }] },
    });
    const { reasons, handoffs, events } = await run(site, FORM);
    expect(reasons).toEqual(["FINAL_REVIEW"]);
    expect(site.clicks()).toEqual(["Next", "Save and continue"]);
    expect(site.values.get("g5")).toBe("Quimby");
    expect(handoffs[0]?.detail).toContain("Everything is filled. Review the application and press Submit yourself.");
    expect(events.filter((e) => e.includes('"agent.step"') && e.includes('"clicked":"next"'))).toHaveLength(2);
  });

  it("waits for the human on a page with an unknown required field, then presses Next itself", async () => {
    const page2 = `${FORM}/2`;
    const site = createFakeSite({
      [FORM]: { fields: [...basics, { id: "g3", kind: "text", label: "Favourite colour", required: true }], next: { text: "Continue", to: page2 } },
      [page2]: { fields: [{ id: "g5", kind: "text", label: "Last name" }] },
    });
    const early: boolean[] = [];
    const { reasons } = await run(site, FORM, {
      onHuman: (step) => {
        site.humanFills("g3", "h");
        // Half-typed answers must not resolve the handoff.
        void step.isResolved(site.page).then((r) => early.push(r));
      },
    });
    expect(reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(early).toEqual([false]);
    expect(site.clicks()).toEqual(["Continue"]);
  });

  it("stops at the step cap", async () => {
    const sites: Record<string, FakeSite> = {};
    const at = (i: number) => `https://careers.example.test/p${i}`;
    for (let i = 0; i < 50; i++) sites[at(i)] = { fields: [{ id: `a${i}`, kind: "text", label: "First name" }, { id: `b${i}`, kind: "text", label: "Last name" }], next: { text: "Next", to: at(i + 1) } };
    const site = createFakeSite(sites);
    const { handoffs, reasons } = await run(site, at(0), { stop: () => true });
    // Nothing to send on screen, so it is not called ready.
    expect(reasons).toEqual(["UNKNOWN_FIELD"]);
    expect(site.clicks()).toHaveLength(40);
    expect(handoffs[0]?.detail).toContain("too many steps");
  });

  it("stops where the only button submits", async () => {
    const site = createFakeSite({ [FORM]: { fields: basics, buttons: [{ aid: "c1", text: "Submit application", type: "submit", inForm: true }] } });
    expect((await run(site, FORM)).reasons).toEqual(["FINAL_REVIEW"]);
    expect(site.clicks()).toEqual([]);
  });

  it("rejects cookies when it can, and never accepts them", async () => {
    const banner = (text: string, aid: string) => ({ aid, text, region: "cookie" as const });
    const both = createFakeSite({ [FORM]: { fields: basics, buttons: [banner("Accept all", "c1"), banner("Reject all", "c2")] } });
    await run(both, FORM);
    expect(both.clicks()).toEqual(["Reject all"]);
    const only = createFakeSite({ [FORM]: { fields: basics, buttons: [banner("Accept all cookies", "c1")] } });
    await run(only, FORM);
    expect(only.clicks()).toEqual([]);
  });

  it("asks for sign-in, then carries on through the form", async () => {
    const page2 = `${FORM}/2`;
    const site = createFakeSite({
      [JOB]: { password: true, buttons: [{ aid: "c1", text: "Sign In" }] },
      [FORM]: { fields: basics, next: { text: "Next", to: page2 } },
      [page2]: { reviewPage: true },
    });
    const { handoffs, reasons } = await run(site, JOB, { onHuman: () => site.humanGoes(FORM) });
    expect(reasons).toEqual(["LOGIN_REQUIRED", "FINAL_REVIEW"]);
    expect(handoffs[0]?.detail).toContain("Sign in or create the account yourself");
    expect(site.values.get("g1")).toBe("Zelda");
    expect(site.clicks()).toEqual(["Next"]);
  });

  it("feeds a rejected page's errors to the model once, then hands over", async () => {
    const site = createFakeSite({
      [FORM]: { fields: [...basics, { id: "g3", kind: "textarea", label: "Why join?" }], next: { text: "Next", to: `${FORM}/2` }, rejects: ["Why join is required"] },
    });
    const { ai, sent } = makeAi(() => reply([]));
    const { reasons } = await run(site, FORM, { ai, stop: (step) => step.detail?.includes("did not accept") !== true });
    // The page was never accepted: the last handoff is not a "ready".
    expect(reasons).toEqual(["UNKNOWN_FIELD", "UNKNOWN_FIELD"]);
    expect(sent).toHaveLength(2);
    expect(JSON.stringify(sent[1]?.body)).toContain("Why join is required");
    expect(site.clicks().length).toBeLessThanOrEqual(3);
  });

  it("clicks only what the code allows, whatever the model proposes", async () => {
    const site = createFakeSite({
      [JOB]: { buttons: [{ aid: "c1", text: "Submit application" }, { aid: "c2", text: "Sign up" }, { aid: "c3", text: "Our story" }] },
    });
    for (const aid of ["c1", "c2", "c3", "hidden99"]) {
      const { ai } = makeAi(() => reply([{ type: "click", aid }], "landing"));
      await expect(run(site, JOB, { ai })).rejects.toThrow(/repeated human handoffs/);
    }
    expect(site.clicks()).toEqual([]);
  });

  it("refuses answers for unknown elements, unlisted options and acknowledgments", async () => {
    const site = createFakeSite({
      [FORM]: {
        fields: [
          ...basics,
          { id: "g3", kind: "select", label: "Preferred team", options: ["Platform", "Mobile"], required: true },
          { id: "g4", kind: "checkbox", label: "I acknowledge the privacy notice", required: true },
        ],
      },
    });
    const { ai, sent } = makeAi(() =>
      reply([
        { type: "select", aid: "g3", value: "Web" },
        { type: "check", aid: "g4", value: "on" },
        { type: "fill", aid: "nope", value: "x" },
        { type: "fill", aid: "g1", value: "Somebody" },
      ]),
    );
    const res = await run(site, FORM, { ai });
    expect(res.reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(site.values.has("g3")).toBe(false);
    expect(site.values.has("g4")).toBe(false);
    expect(site.values.get("g1")).toBe("Zelda");
    expect(JSON.stringify(sent.map((r) => r.body))).not.toContain("acknowledge the privacy");
    // The checkbox, the unknown id, and the field that already has its answer.
    expect(res.events.filter((e) => e.includes("agent.refused"))).toHaveLength(3);
  });

  it("ticks an acknowledgment only when the user opted in, and says so on the review screen", async () => {
    const fields: FakeField[] = [...basics, { id: "g3", kind: "checkbox", label: "I acknowledge the privacy notice", required: true }];
    for (const autoAcknowledge of [false, true]) {
      const site = createFakeSite({ [FORM]: { fields } });
      const report: FillReportEntry[] = [];
      const ctx: FillerContext = {
        page: site.page,
        jobUrl: FORM,
        signal: new AbortController().signal,
        profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers: { ...answers, ...(autoAcknowledge ? { autoAcknowledge } : {}) }, resume: null },
        report: (e) => void report.push(e),
      };
      for await (const step of createGenericFiller(fast).run(ctx)) if (step.kind === "NEEDS_HUMAN") break;
      expect(site.values.has("g3")).toBe(autoAcknowledge);
      expect(report.some((r) => r.outcome === "AUTO_ACK")).toBe(autoAcknowledge);
    }
  });

  it("follows a landing page's Apply link to an ATS adapter", async () => {
    const gh = "https://boards.greenhouse.io/acme/jobs/1";
    const site = createFakeSite({ [JOB]: { apply: { text: "Apply now", href: gh } } });
    const seen: string[] = [];
    const adapter: FormFiller = {
      matches: (u) => u.includes("greenhouse.io"),
      async *run(ctx) {
        seen.push(ctx.jobUrl);
        yield { kind: "SUBMITTED" };
      },
    };
    await run(site, JOB, { adapters: [adapter] });
    expect(seen).toEqual([gh]);
    expect(site.clicks()).toEqual([]);
  });

  it("falls back to the agent when an adapter cannot find its form", async () => {
    const site = createFakeSite({ [FORM]: { fields: basics } });
    const missing: FormFiller = {
      matches: () => true,
      async *run() {
        yield { kind: "CONTINUE" };
        throw new FormNotFoundError("Lever application form not found on the page");
      },
    };
    const steps: string[] = [];
    const ctx: FillerContext = { page: site.page, jobUrl: FORM, signal: new AbortController().signal, profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume: null } };
    for await (const step of withAgentFallback(missing, createGenericFiller(fast)).run(ctx)) {
      if (step.kind !== "NEEDS_HUMAN") continue;
      steps.push(step.reason);
      break;
    }
    expect(steps).toEqual(["FINAL_REVIEW"]);
    expect(site.values.get("g1")).toBe("Zelda");
  });

  it("follows the landing page's Apply link without clicking, or clicks an Apply button once", async () => {
    const linked = createFakeSite({ [JOB]: { apply: { text: "Apply now", href: FORM } }, [FORM]: { fields: basics } });
    await run(linked, JOB);
    expect(linked.clicks()).toEqual([]);
    expect(linked.values.get("g1")).toBe("Zelda");

    const button = createFakeSite({ [JOB]: { apply: { text: "Apply for this job", to: FORM } }, [FORM]: { fields: basics } });
    await run(button, JOB);
    expect(button.clicks()).toEqual(["Apply for this job"]);
    expect(button.values.get("g1")).toBe("Zelda");

    const dead = createFakeSite({ [JOB]: { apply: { text: "Apply" } } });
    const { reasons } = await run(dead, JOB, { onHuman: () => dead.humanGoes(JOB) }).catch(() => ({ reasons: ["GAVE_UP"] }));
    expect(dead.clicks()).toEqual(["Apply"]);
    expect(reasons).toEqual(["GAVE_UP"]);
  });

  it("asks the human rather than following an Apply link to an unknown site", async () => {
    const site = createFakeSite({ [JOB]: { apply: { text: "Apply", href: "https://other.example.test/x" } }, [FORM]: { fields: basics } });
    const { reasons } = await run(site, JOB, { onHuman: () => site.humanGoes(FORM) });
    expect(reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(site.actions.filter((a) => a.type === "goto")).toHaveLength(1);
  });

  it("hands an embedded or linked Greenhouse form, or a redirect to one, to that adapter", async () => {
    const embed = "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1";
    const seen: string[] = [];
    const adapter: FormFiller = {
      matches: (u) => u.includes("greenhouse.io"),
      async *run(ctx) {
        seen.push(ctx.jobUrl);
        yield { kind: "SUBMITTED" };
      },
    };
    const framed = createFakeSite({ [JOB]: { fields: [{ id: "n1", kind: "email", label: "Newsletter email" }], iframes: [embed] } });
    await run(framed, JOB, { adapters: [adapter] });
    const linked = createFakeSite({ [JOB]: { apply: { text: "Apply", href: embed } } });
    await run(linked, JOB, { adapters: [adapter] });
    const moved = createFakeSite({}, { redirects: { [JOB]: embed } });
    await run(moved, JOB, { adapters: [adapter] });
    expect(seen).toEqual([embed, embed, embed]);
    expect(framed.values.size).toBe(0);
  });

  it("goes into a same-origin iframe", async () => {
    const site = createFakeSite({ [JOB]: { iframes: [FORM] }, [FORM]: { fields: basics } });
    await run(site, JOB);
    expect(site.values.get("g1")).toBe("Zelda");
  });

  it("leaves account sites and sign-in pages to the human", async () => {
    const workday = "https://acme.wd1.myworkdayjobs.com/en-US/careers/job/1";
    const site = createFakeSite({ [workday]: { fields: basics, password: true }, [FORM]: { fields: basics } });
    const { handoffs, reasons } = await run(site, workday, { onHuman: () => site.humanGoes(FORM) });
    expect(reasons).toEqual(["LOGIN_REQUIRED", "FINAL_REVIEW"]);
    expect(handoffs[0]?.detail).toContain("Workday needs your own account");

    const wall = createFakeSite({ [JOB]: { fields: basics, password: true }, [FORM]: { fields: basics } });
    const second = await run(wall, JOB, { onHuman: () => wall.humanGoes(FORM) });
    expect(second.reasons).toEqual(["LOGIN_REQUIRED", "FINAL_REVIEW"]);
  });

  it("hands off a CAPTCHA wall, and leaves a CAPTCHA beside a form for the submit", async () => {
    const wall = createFakeSite({ [JOB]: { captcha: true }, [FORM]: { fields: basics } });
    expect((await run(wall, JOB, { onHuman: () => wall.humanGoes(FORM) })).reasons).toEqual(["CAPTCHA", "FINAL_REVIEW"]);
    const beside = createFakeSite({ [JOB]: { fields: basics, captcha: true } });
    const { handoffs } = await run(beside, JOB);
    expect(handoffs.map((h) => h.reason)).toEqual(["FINAL_REVIEW"]);
    expect(handoffs[0]?.detail).toContain("CAPTCHA");
    expect(beside.clicks()).toEqual([]);
  });

  it("applies only exact AI choices and drafts, and names them for review", async () => {
    const fields: FakeField[] = [
      ...basics,
      { id: "g3", kind: "select", label: "Preferred team", options: ["Platform", "Mobile"], required: true },
      { id: "g4", kind: "textarea", label: "Why do you want to join?", required: true },
    ];
    const good = createFakeSite({ [JOB]: { fields } });
    const { ai } = makeAi(model("Platform"));
    const res = await run(good, JOB, { ai });
    expect(res.reasons).toEqual(["FINAL_REVIEW"]);
    expect(good.values.get("g3")).toBe("Platform");
    expect(good.values.get("g4")).toBe("I built CI at Acme Widgets.");
    expect(res.handoffs[0]?.detail).toContain("Preferred team");
    expect(res.report.filter((r) => r.source === "ai")).toHaveLength(2);
    expect(res.logged).not.toContain("I built CI");

    const bad = createFakeSite({ [JOB]: { fields } });
    const res2 = await run(bad, JOB, { ai: makeAi(model("Platform team", "Email me at x@y.zz")).ai });
    expect(res2.reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    expect(bad.values.has("g3")).toBe(false);
    expect(bad.values.has("g4")).toBe(false);
  });

  it("asks once more for drafts that claim too much, then leaves them to the user", async () => {
    const fields: FakeField[] = [...basics, { id: "g4", kind: "textarea", label: "Why do you want to join?", required: true }];
    const claim = "I ran workloads on AWS.";
    for (const [second, filled] of [["I built CI at Acme Widgets.", true], [claim, false]] as const) {
      const site = createFakeSite({ [JOB]: { fields } });
      let calls = 0;
      const { ai, sent } = makeAi((req) => model("", calls++ === 0 ? claim : second)(req));
      const res = await run(site, JOB, { ai });
      expect(sent).toHaveLength(2);
      expect(sent[1]?.body.messages[0]?.content).toContain("was rejected");
      expect(site.values.get("g4")).toBe(filled ? second : undefined);
      expect(res.reasons).toEqual(filled ? ["FINAL_REVIEW"] : ["UNKNOWN_FIELD", "FINAL_REVIEW"]);
      if (!filled) expect(res.logged).toContain("UNSUPPORTED_TECH");
    }
  });

  it("leaves an experience the data does not show to the user, with a note, never a denial", async () => {
    const fields: FakeField[] = [...basics, { id: "g4", kind: "textarea", label: "Describe your experience working in a remote or async setting.", required: true }];
    for (const draft of ["I have not worked in a remote or async setting before.", null]) {
      const site = createFakeSite({ [JOB]: { fields } });
      const { ai } = makeAi((req) => reply(draft === null ? [] : pageOf(req).elements.map((e) => ({ type: "fill", aid: e.aid, value: draft }))));
      const res = await run(site, JOB, { ai });
      expect(site.values.has("g4")).toBe(false);
      expect(res.report.find((r) => r.label.startsWith("Describe"))).toMatchObject({ outcome: "NEEDS_YOU", kind: "textarea", note: UNKNOWN_ABOUT_YOU });
    }
  });

  it("never gives the candidate's address to a history section without panels", async () => {
    const work = "Work Experience";
    const home: FakeField[] = [
      { id: "h1", kind: "text", label: "City", section: "Personal Information" },
      { id: "h2", kind: "tel", label: "Company Phone Number", section: work },
      { id: "h3", kind: "text", label: "City", section: work },
      { id: "h4", kind: "text", label: "Address Line 1", section: work },
      { id: "h5", kind: "text", label: "Address Line 1", section: "Contact" },
    ];
    const site = createFakeSite({ [JOB]: { fields: [...basics, ...home] } });
    await run(site, JOB, { answers: { ...answers, addressLine1: "1 Sentinel Way" } });
    expect(site.values.get("h1")).toBe("Wilmington");
    expect(site.values.get("h5")).toBe("1 Sentinel Way");
    for (const id of ["h2", "h3", "h4"]) expect(site.values.has(id)).toBe(false);
  });

  it("never sends EEO questions or answers to the model, and leaves them blank without consent", async () => {
    const fields: FakeField[] = [
      ...basics,
      { id: "g3", kind: "select", label: "Gender", options: ["Male", "Female", "Decline to self-identify"], required: true },
      { id: "g4", kind: "select", label: "Please select one", options: ["Alpha", "Beta"], required: true, eeoSection: true },
      { id: "g5", kind: "checkboxes", label: "Race", options: ["Asian", "White"], required: true, eeoSection: true },
      { id: "g6", kind: "textarea", label: "Why join?", required: true },
    ];
    for (const consented of [false, true]) {
      const site = createFakeSite({ [JOB]: { fields } });
      const { ai, sent } = makeAi(model("Alpha"));
      const res = await run(site, JOB, { ai, ...(consented ? { eeo } : {}) });
      const bodies = JSON.stringify(sent.map((r) => r.body));
      for (const s of ["Gender", "Please select one", "Alpha", "Asian", "sentinel"]) expect(bodies).not.toContain(s);
      expect(res.logged).not.toContain("sentinel");
      expect(site.values.has("g4")).toBe(false);
      if (!consented) expect(site.values.has("g3")).toBe(false);
      expect(sent).toHaveLength(1);
    }
  });

  it("reports SUBMITTED only after a human had the form and a confirmation replaced it", async () => {
    const done = "https://careers.example.test/thanks";
    const site = createFakeSite({ [JOB]: { fields: basics, content: "Once your application has been submitted we reply." }, [done]: {} });
    const steps: string[] = [];
    const ctx: FillerContext = { page: site.page, jobUrl: JOB, signal: new AbortController().signal, profile: { fullName: "Z", email: "z@example.test", answers, resume: null } };
    for await (const step of createGenericFiller(fast).run(ctx)) {
      if (step.kind === "CONTINUE") continue;
      steps.push(step.kind === "NEEDS_HUMAN" ? step.reason : step.kind);
      if (steps.length === 2) site.humanGoes(done);
    }
    expect(steps).toEqual(["FINAL_REVIEW", "FINAL_REVIEW", "SUBMITTED"]);
  });
});

describe("generic click guard and URL rules", () => {
  const button: Target = { found: true, tag: "button", type: "button", text: "Yes", inLink: false, buttonType: "", combo: false, option: false, toggle: true, editable: false, pressed: false, value: "" };

  it("allows only combobox inputs, options and field toggles", () => {
    expect(mayClick(button)).toBe(true);
    expect(mayClick({ ...button, toggle: false })).toBe(false);
    expect(mayClick({ ...button, type: "submit" })).toBe(false);
    expect(mayClick({ ...button, inLink: true })).toBe(false);
    for (const text of ["Submit", "Send", "Apply", "Finish", "Next", "Continue", "Review"]) expect(mayClick({ ...button, text })).toBe(false);
    expect(mayClick({ ...button, tag: "li", type: "", toggle: false, option: true, buttonType: "submit" })).toBe(false);
  });

  it("knows account sites and the fixture site", () => {
    expect(accountSite("https://x.icims.com/jobs/1")).toBe("iCIMS");
    expect(accountSite("https://careers.example.com/1")).toBeNull();
    expect(isFixtureUrl("http://fixtures/job/basic")).toBe(true);
    expect(isFixtureUrl("https://fixtures.example.com/job")).toBe(false);
  });
});

describe("generic filler: sites that ban automation", () => {
  it("never fills LinkedIn, however often the human resumes", async () => {
    const url = "https://www.linkedin.com/jobs/view/1";
    const site = createFakeSite({ [url]: { fields: basics } });
    await expect(run(site, url)).rejects.toThrow(/repeated human handoffs/);
    expect(site.values.size).toBe(0);
  });
});

describe("generic filler: no-form diagnostics", () => {
  it("logs what the page held, without query strings or fragments, before asking the human", async () => {
    const landing = "https://acme.example/careers/42?token=SECRETQUERY#frag";
    const site = createFakeSite({
      [landing]: { iframes: ["https://widgets.example/embed/panel?email=SECRETQUERY#frag", "srcdoc"], cookieBanner: true },
      [FORM]: { fields: basics },
    });
    const { reasons, events } = await run(site, landing, { onHuman: () => site.humanGoes(FORM) });
    expect(reasons).toEqual(["UNKNOWN_FIELD", "FINAL_REVIEW"]);
    const found = events.filter((e) => e.includes('"agent.no_form"'));
    expect(found.map((e) => JSON.parse(e) as unknown)).toEqual([
      { event: "agent.no_form", code: "NO_FORM", shadowHosts: 0, url: "https://acme.example/careers/42", fields: 0, controls: 0, iframes: ["widgets.example/embed/panel", "srcdoc"], cookieBanner: true },
    ]);
    expect(found.join("")).not.toMatch(/SECRETQUERY|\?|#/);
  });
});

describe("demographic-data consent", () => {
  const label = "I consent to Acme processing my demographic survey responses";
  const form = () => createFakeSite({ [FORM]: { fields: [...basics, { id: "d1", kind: "checkbox", label, required: true, eeoSection: true }], buttons: [{ aid: "s", text: "Submit application", type: "submit" }] } });

  it("is ticked in the EEO section only under its own switch", async () => {
    const off = await run(form(), FORM, { answers: { ...answers, autoAcknowledge: true } });
    expect(off.report.find((e) => e.label === label)).toMatchObject({ outcome: "NEEDS_YOU" });
    const ticked = await run(form(), FORM, { answers: { ...answers, autoDemographicConsent: true } });
    expect(ticked.report.find((e) => e.label === label)).toMatchObject({ outcome: "AUTO_ACK" });
  });
});

describe("done tapped before the form is sent", () => {
  it("asks for the final review again every time and touches nothing", async () => {
    const site = createFakeSite({ [JOB]: { fields: basics } });
    const gen = createGenericFiller({ ...fast, adapters: [] }).run({
      page: site.page,
      jobUrl: JOB,
      signal: new AbortController().signal,
      profile: { fullName: "Zelda Quimby", email: "zelda@example.test", answers, resume },
      log: () => undefined,
    });
    let filled = -1;
    for (let reviews = 0; reviews < 11; ) {
      const next = await gen.next();
      expect(next.done).toBeFalsy();
      if (next.value?.kind !== "NEEDS_HUMAN" || next.value.reason !== "FINAL_REVIEW") continue;
      if (reviews++ === 0) filled = site.actions.length;
    }
    expect(site.actions.length).toBe(filled);
  });
});
