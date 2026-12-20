import { describe, expect, it } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { createFakeGreenhousePage, type FakeFieldSpec } from "./fake-greenhouse-page";
import { confirmationShown, createGreenhouseFiller, isGreenhouseUrl } from "./greenhouse-filler";
import type { FileUpload, FillerContext, StepResult } from "./types";

type Human = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

const resumeData: ResumeData = {
  schemaVersion: 1,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [{ label: "LinkedIn", url: "https://linkedin.com/in/zq" }] },
  work: [], education: [], skills: [], certifications: [], projects: [],
};
const answers = buildCandidateAnswers(resumeData, { workAuthorization: "US citizen", requiresSponsorship: false });
const resume: FileUpload = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 test") };
const SECRETS = ["Zelda", "Quimby", "zelda.q@example.test", "910-555-0188", "linkedin.com/in/zq"];

const fields = (): FakeFieldSpec[] => [
  { selector: "#first_name", label: "First Name *", kind: "text", required: true },
  { selector: "#last_name", label: "Last Name *", kind: "text", required: true },
  { selector: "#email", label: "Email *", kind: "email", required: true },
  { selector: "#phone", label: "Phone", kind: "tel", required: false },
  { selector: "#resume", label: "Resume/CV", kind: "file", required: true },
  { selector: "#cover_letter", label: "Cover Letter", kind: "file", required: false },
  { selector: "#question_1", label: "LinkedIn Profile", kind: "text", required: false },
  { selector: "#question_2", label: "Are you legally authorized to work in the United States?", kind: "combobox", required: true, menu: ["Yes", "No"] },
  { selector: "#question_3", label: "Will you now or in the future require sponsorship?", kind: "select", required: true, options: ["Yes", "No"] },
  { selector: "#question_4", label: "Gender", kind: "select", required: false, options: ["Male", "Female", "Decline"], eeoSection: true },
];

const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 60, optionWaitMs: 10 };

function setup(specs: FakeFieldSpec[] = fields(), over: Partial<FillerContext["profile"]> = {}, ac = new AbortController()) {
  const fake = createFakeGreenhousePage(specs);
  const events: string[] = [];
  const ctx: FillerContext = {
    page: fake.page, jobUrl: "https://job-boards.greenhouse.io/acme/jobs/1", signal: ac.signal,
    profile: { fullName: "Zelda Quimby", email: "zelda.q@example.test", answers, resume, ...over },
    log: (event, data) => void events.push(JSON.stringify({ event, ...data })),
  };
  return { fake, ctx, events, ac };
}

/** Pulls every step; `onHuman` plays the human at each handoff. Stops after SUBMITTED or the generator's end. */
async function drive(gen: AsyncGenerator<StepResult>, onHuman: (h: Human) => void | Promise<void> = () => undefined) {
  const steps: StepResult[] = [];
  for (;;) {
    const r = await gen.next();
    if (r.done) return steps;
    steps.push(r.value);
    if (r.value.kind === "SUBMITTED") return steps;
    if (r.value.kind === "NEEDS_HUMAN") await onHuman(r.value);
  }
}
const kinds = (steps: StepResult[]) => steps.map((s) => (s.kind === "NEEDS_HUMAN" ? s.reason : s.kind));

describe("matches()", () => {
  it.each([
    ["https://job-boards.greenhouse.io/acme/jobs/1", true],
    ["https://boards.greenhouse.io/acme/jobs/1", true],
    ["https://job-boards.eu.greenhouse.io/acme/jobs/1", true],
    ["https://boards.eu.greenhouse.io/acme/jobs/1", true],
    ["https://evil-greenhouse.io/x", false],
    ["https://job-boards.greenhouse.io.evil.com/x", false],
    ["https://greenhouse.io/x", false],
    ["https://acme.com/careers?gh_jid=123", false],
    ["http://boards.greenhouse.io/acme/jobs/1", false],
    ["not a url", false],
  ])("%s -> %s", (url, expected) => {
    expect(isGreenhouseUrl(url)).toBe(expected);
    expect(createGreenhouseFiller().matches(url)).toBe(expected);
  });
});

describe("happy path", () => {
  it("fills known fields, uploads the resume, then waits at FINAL_REVIEW until a confirmation page shows", async () => {
    const { fake, ctx } = setup();
    const gen = createGreenhouseFiller(fast).run(ctx);
    const steps = await drive(gen, (h) => {
      if (h.reason === "FINAL_REVIEW") fake.setUrl("https://job-boards.greenhouse.io/acme/jobs/1/confirmation");
    });

    expect(kinds(steps)).toEqual(["CONTINUE", "CONTINUE", "CONTINUE", "FINAL_REVIEW", "SUBMITTED"]);
    expect(fake.values.get("#first_name")).toBe("Zelda");
    expect(fake.values.get("#last_name")).toBe("Quimby");
    expect(fake.values.get("#email")).toBe("zelda.q@example.test");
    expect(fake.values.get("#phone")).toBe("910-555-0188");
    expect(fake.values.get("#question_1")).toBe("https://linkedin.com/in/zq");
    expect(fake.values.get("#question_3")).toBe("No");
    expect(fake.actions).toContainEqual({ type: "click", selector: '[role="option"]', detail: "Yes" });
    expect(fake.files.get("#resume")?.name).toBe("resume.pdf");
    expect(fake.files.has("#cover_letter")).toBe(false);
  });

  it("leaves the EEO section and optional unknowns untouched", async () => {
    const { fake, ctx } = setup();
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });
    expect(fake.actions.some((a) => a.selector === "#question_4")).toBe(false);
  });

  it("FINAL_REVIEW isResolved is read-only and only true on a Greenhouse confirmation", async () => {
    const { fake, ctx } = setup();
    let review: Human | undefined;
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason !== "FINAL_REVIEW") return;
      review = h;
      fake.setUrl("/confirmation");
    });
    expect(review).toBeDefined();
    if (!review) return;

    const before = fake.actions.length;
    fake.setUrl("https://job-boards.greenhouse.io/acme/jobs/1");
    expect(await review.isResolved(fake.page)).toBe(false);
    fake.state.html = "<p>Thank you for applying to Acme</p>";
    expect(await review.isResolved(fake.page)).toBe(true);
    fake.state.html = "<p>Your application has been submitted.</p>";
    expect(await confirmationShown(fake.page)).toBe(true);
    fake.state.html = "<p>Review your answers</p>";
    expect(await confirmationShown(fake.page)).toBe(false);
    fake.setUrl("https://job-boards.greenhouse.io/acme/jobs/1/confirmation?x=1");
    expect(await review.isResolved(fake.page)).toBe(true);
    expect(fake.actions.length).toBe(before);
  });

  it("re-prompts the final review if the human resumes before submitting, but not forever", async () => {
    const { ctx } = setup();
    const outcome = await drive(createGreenhouseFiller({ ...fast, maxHandoffs: 3 }).run(ctx)).then(() => null, (e: unknown) => e);
    expect(outcome).toBeInstanceOf(Error);
    expect((outcome as Error).message).toMatch(/not submitted/);
  });
});

describe("safety: never submits", () => {
  it("only fills, selects, checks, uploads, and clicks react-select options; nothing submit-like is ever targeted", async () => {
    const specs = fields();
    specs.push({ selector: "#submit_app", label: "Email", kind: "text", required: true }); // hostile: a field whose selector says submit
    specs.push({ selector: "#question_9", label: "Are you willing to relocate?", kind: "combobox", required: true, menu: ["Submit application", "Yes"] });
    const { fake, ctx } = setup(specs);
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });

    for (const a of fake.actions) {
      expect(["fill", "selectOption", "check", "setInputFiles", "click"]).toContain(a.type);
      expect(a.selector).not.toMatch(/submit/i);
      expect(a.detail ?? "").not.toMatch(/submit/i);
      if (a.type === "click") expect(a.selector).toBe('[role="option"]');
    }
    expect(fake.actions.some((a) => a.type === "press")).toBe(false);
    expect(fake.actions.some((a) => a.selector === "#submit_app")).toBe(false);
    // The hostile required field degraded to a human handoff instead of being touched.
    expect(kinds(steps)).toContain("UNKNOWN_FIELD");
    expect(fake.actions).toContainEqual({ type: "click", selector: '[role="option"]', detail: "Yes" });
  });

  it("the only other click allowed is the page's own Apply control, and only before the form exists", async () => {
    const { fake, ctx } = setup();
    fake.state.formPresent = false;
    fake.state.applyControl = true;
    fake.state.formAppearsAfterApply = true;
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });
    const clicks = fake.actions.filter((a) => a.type === "click").map((a) => a.selector);
    expect(clicks).toContain('[data-applyos-apply="1"]');
    expect(clicks.filter((c) => c !== '[role="option"]' && c !== '[data-applyos-apply="1"]')).toEqual([]);
  });
});

describe("handoffs", () => {
  it("an unknown required field (essay) -> one UNKNOWN_FIELD handoff, then FINAL_REVIEW; resolved only once the field has a value, read-only", async () => {
    const specs = fields();
    specs.push({ selector: "#question_7", label: "Why do you want to work here?", kind: "textarea", required: true });
    specs.push({ selector: "#question_8", label: "Anything else?", kind: "textarea", required: false });
    const { fake, ctx } = setup(specs);
    const steps: StepResult[] = [];
    const gen = createGreenhouseFiller(fast).run(ctx);
    let unknown: Human | undefined;
    for (;;) {
      const r = await gen.next();
      if (r.done) break;
      steps.push(r.value);
      if (r.value.kind === "NEEDS_HUMAN" && r.value.reason === "UNKNOWN_FIELD") {
        unknown = r.value;
        const before = fake.actions.length;
        expect(await r.value.isResolved(fake.page)).toBe(false);
        fake.humanFills("#question_7", "my own words");
        expect(await r.value.isResolved(fake.page)).toBe(true);
        expect(fake.actions.length).toBe(before);
      }
      if (r.value.kind === "NEEDS_HUMAN" && r.value.reason === "FINAL_REVIEW") break;
    }
    expect(unknown).toBeDefined();
    expect(kinds(steps).filter((k) => k === "UNKNOWN_FIELD")).toHaveLength(1);
    expect(kinds(steps).at(-1)).toBe("FINAL_REVIEW");
    expect(fake.actions.some((a) => a.selector === "#question_7" || a.selector === "#question_8")).toBe(false);
  });

  it("no stored resume -> the resume field goes to a human", async () => {
    const { fake, ctx } = setup(fields(), { resume: null });
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") {
        expect(fake.files.size).toBe(0);
        fake.humanFills("#resume");
      }
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });
    expect(kinds(steps)).toContain("UNKNOWN_FIELD");
    expect(fake.actions.some((a) => a.type === "setInputFiles")).toBe(false);
  });

  it("a visible CAPTCHA challenge hands off before anything is filled; the invisible badge alone does not", async () => {
    const a = setup();
    a.fake.state.recaptchaFrame = true;
    a.fake.state.challengeVisible = true;
    const gen = createGreenhouseFiller(fast).run(a.ctx);
    const first = (await gen.next()).value as Human;
    expect(first).toMatchObject({ kind: "NEEDS_HUMAN", reason: "CAPTCHA" });
    expect(a.fake.actions).toEqual([]);
    expect(await first.isResolved(a.fake.page)).toBe(false);
    a.fake.state.challengeVisible = false; // human solved it
    expect(await first.isResolved(a.fake.page)).toBe(true);
    expect(((await gen.next()).value as StepResult).kind).toBe("CONTINUE");

    const b = setup();
    b.fake.state.recaptchaFrame = true; // badge frame only
    b.fake.state.challengeVisible = false;
    const steps = await drive(createGreenhouseFiller(fast).run(b.ctx), (h) => {
      if (h.reason === "FINAL_REVIEW") b.fake.setUrl("/confirmation");
    });
    expect(kinds(steps)).not.toContain("CAPTCHA");
  });

  it("a page with a 'verify you are human' notice is a CAPTCHA handoff", async () => {
    const a = setup();
    a.fake.state.recaptchaFrame = true;
    a.fake.state.html = "<p>Please Verify you are human</p>";
    const first = (await createGreenhouseFiller(fast).run(a.ctx).next()).value as Human;
    expect(first.reason).toBe("CAPTCHA");
  });
});

describe("degrading per field", () => {
  it("a required field that refuses input -> human; an optional one is left alone", async () => {
    const specs = fields().map((s) => (s.selector === "#last_name" || s.selector === "#question_1" ? { ...s, refuseInput: true } : s));
    const { fake, ctx, events } = setup(specs);
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#last_name", "typed by human");
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });
    expect(kinds(steps).filter((k) => k === "UNKNOWN_FIELD")).toHaveLength(1);
    expect(events.some((e) => e.includes("NOT_STUCK"))).toBe(true);
  });

  it("a field that hangs hits its timeout and degrades instead of stalling the run", async () => {
    const specs = fields().map((s) => (s.selector === "#email" ? { ...s, hang: true } : s));
    const { fake, ctx } = setup(specs);
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#email", "h@example.test");
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });
    expect(kinds(steps)).toContain("UNKNOWN_FIELD");
    expect(kinds(steps).at(-1)).toBe("SUBMITTED");
  });

  it("a combobox with no matching option is cleared and handed over", async () => {
    const specs = fields().map((s) => (s.selector === "#question_2" ? { ...s, menu: ["Maybe"] } : s));
    const { fake, ctx } = setup(specs);
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#question_2");
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });
    expect(kinds(steps)).toContain("UNKNOWN_FIELD");
    expect(fake.actions.filter((a) => a.type === "click")).toEqual([]);
    expect(fake.lastTyped()).toBe("");
  });

  it("errors raised by the page never leak values into logs", async () => {
    const specs = fields().map((s) => (s.selector === "#first_name" ? { ...s, throwWithValue: true } : s));
    const { fake, ctx, events } = setup(specs);
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#first_name", "h");
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });
    const logged = events.join("\n");
    expect(logged).toContain("greenhouse.field_degraded");
    for (const secret of SECRETS) expect(logged).not.toContain(secret);
  });
});

describe("failure and abort", () => {
  it("throws a clear, content-free error when the form never appears", async () => {
    const { fake, ctx } = setup();
    fake.state.formPresent = false;
    fake.state.html = "<p>Zelda Quimby secret page text</p>";
    const err = await createGreenhouseFiller(fast).run(ctx).next().then(() => null, (e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    const message = (err as Error).message;
    expect(message).toMatch(/form not found/i);
    for (const secret of [...SECRETS, "secret page text"]) expect(message).not.toContain(secret);
  });

  it("throws when the form has no fields", async () => {
    const { ctx } = setup([]);
    await expect(createGreenhouseFiller(fast).run(ctx).next()).rejects.toThrow(/no recognizable fields/);
  });

  it("stops when aborted, before and during the run", async () => {
    const ac = new AbortController();
    ac.abort();
    const pre = setup(fields(), {}, ac);
    await expect(createGreenhouseFiller(fast).run(pre.ctx).next()).rejects.toThrow();
    expect(pre.fake.actions).toEqual([]);

    const mid = setup();
    const gen = createGreenhouseFiller(fast).run(mid.ctx);
    await gen.next(); // discovery CONTINUE
    mid.ac.abort();
    await expect(gen.next()).rejects.toThrow();
    expect(mid.fake.actions).toEqual([]);
  });
});
