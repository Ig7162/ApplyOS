import { describe, expect, it, vi } from "vitest";
import type { ResumeData } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import type { FillReportEntry } from "@/domain/fill-report";
import { mapField } from "@/domain/form-field-mapping";
import { z } from "zod";
import { GuardedActor, MENU_OPTION_SELECTORS, RESUME_FILE_GROUP, RESUME_REMOVE_SELECTOR, ResumeSwapActor, resolveOwnMenu } from "./greenhouse/actions";
import { createFakeGreenhousePage, HIDDEN_COUNTRY_OPTIONS, isOptionClickSelector, type FakeFieldSpec } from "./fake-greenhouse-page";
import { confirmationShown, createGreenhouseFiller, isGreenhouseUrl } from "./greenhouse-filler";
import type { FileUpload, FillerContext, LocatorLike, StepResult } from "./types";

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

/** What a person does: click the input (opens the menu), then type. */
const typeInto = async (l: LocatorLike, text: string): Promise<void> => {
  await l.click();
  await l.pressSequentially(text);
};

const OPT_CLICK = /^\[data-applyos-opt="\d+"\]$/;
const fast = { formWaitMs: 20, pollMs: 5, sleep: async () => undefined, fieldTimeoutMs: 60, optionWaitMs: 10, stuckGraceMs: 20 };

function setup(specs: FakeFieldSpec[] = fields(), over: Partial<FillerContext["profile"]> = {}, ac = new AbortController(), init: { hydrationReset?: boolean; phoneListVisible?: boolean } = {}) {
  const fake = createFakeGreenhousePage(specs, init);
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
    ["https://acme.com/careers?gh_jid=123", true],
    ["https://acme.com/careers?gh_jid=abc", false],
    ["http://acme.com/careers?gh_jid=123", false],
    ["https://job-boards.greenhouse.io/embed/job_app?for=acme&token=1", true],
    ["https://boards.greenhouse.io/embed/job_app?for=acme&token=1", true],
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
    expect(fake.actions).toContainEqual({ type: "click", selector: expect.stringMatching(OPT_CLICK), detail: "Yes" });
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

  it("asks for the final review again however often the human resumes before submitting", async () => {
    const { ctx, fake } = setup();
    const gen = createGreenhouseFiller({ ...fast, maxHandoffs: 3 }).run(ctx);
    let reviews = 0;
    let filled = 0;
    while (reviews < 11) {
      const next = await gen.next();
      if (next.done) break;
      if (next.value.kind === "NEEDS_HUMAN" && next.value.reason === "FINAL_REVIEW") {
        reviews += 1;
        if (reviews === 1) filled = fake.actions.length;
      }
    }
    expect(reviews).toBe(11);
    expect(fake.actions.length).toBe(filled);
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
      expect(["fill", "selectOption", "check", "setInputFiles", "click", "open", "type", "press"]).toContain(a.type);
      if (a.type === "press") expect(["ControlOrMeta+a", "Backspace"]).toContain(a.detail);
      expect(a.selector).not.toMatch(/submit/i);
      expect(a.detail ?? "").not.toMatch(/submit/i);
      if (a.type === "click") expect(isOptionClickSelector(a.selector)).toBe(true);
      expect(`${a.selector} ${a.detail ?? ""}`).not.toMatch(/autofill my application|add another|locate me/i);
    }
    expect(fake.actions.some((a) => a.type === "press" && !["ControlOrMeta+a", "Backspace"].includes(a.detail ?? ""))).toBe(false);
    expect(fake.actions.some((a) => a.detail === "Enter" || a.detail === "Tab")).toBe(false); // (d) Enter/Tab are never pressed
    expect(fake.actions.some((a) => a.selector === "#submit_app")).toBe(false);
    // The hostile required field degraded to a human handoff instead of being touched.
    expect(kinds(steps)).toContain("UNKNOWN_FIELD");
    expect(fake.actions).toContainEqual({ type: "click", selector: expect.stringMatching(OPT_CLICK), detail: "Yes" });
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
    expect(clicks.filter((c) => !isOptionClickSelector(c) && c !== '[data-applyos-apply="1"]')).toEqual([]);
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

  it("hands every later field to the human once a field action never settles", async () => {
    const specs = fields().map((s) => (s.selector === "#email" ? { ...s, hang: true } : s));
    const events: Array<[string, Record<string, unknown> | undefined]> = [];
    const { fake, ctx } = setup(specs);
    const gen = createGreenhouseFiller(fast).run({ ...ctx, log: (event, data) => void events.push([event, data]) });
    for (let r = await gen.next(); !r.done && r.value.kind === "CONTINUE"; r = await gen.next());
    expect(events.filter(([e]) => e === "greenhouse.actor_stuck")).toHaveLength(1);
    expect(events.some(([, d]) => d?.code === "ACTOR_STUCK")).toBe(true);
    const emailAt = fake.actions.findIndex((a) => a.selector === "#email");
    expect(fake.actions.slice(emailAt + 1)).toEqual([]);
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

describe("per-field diagnostics", () => {
  type Payload = Record<string, unknown>;
  const eventsOf = (events: string[], name: string): Payload[] =>
    events.map((e) => JSON.parse(e) as Payload).filter((e) => e.event === name);
  const byLabel = (rows: Payload[], label: string): Payload => {
    const row = rows.find((r) => r.label === label);
    if (!row) throw new Error(`no greenhouse.field event for label ${label}`);
    return row;
  };
  const finish = (fake: ReturnType<typeof setup>["fake"]) => (h: Human) => {
    if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
  };

  it("emits exactly one greenhouse.field per enumerated (non-EEO) field with the right outcome, plus a summary", async () => {
    const specs = fields();
    specs.push({ selector: "#already", label: "  Preferred   name\n ", kind: "text", required: false, initialValue: "pre" });
    const { fake, ctx, events } = setup(specs);
    await drive(createGreenhouseFiller(fast).run(ctx), finish(fake));

    const rows = eventsOf(events, "greenhouse.field");
    expect(rows).toHaveLength(specs.filter((s) => !s.eeoSection).length);
    expect(rows.some((r) => r.label === "Gender")).toBe(false);
    expect(byLabel(rows, "First Name *")).toMatchObject({ kind: "text", required: true, filled: true, outcome: "FILLED" });
    expect(byLabel(rows, "Resume/CV")).toMatchObject({ kind: "file", outcome: "RESUME_UPLOADED" });
    expect(byLabel(rows, "Cover Letter").outcome).toBe("SKIPPED");
    expect(byLabel(rows, "Are you legally authorized to work in the United States?").outcome).toBe("FILLED");
    expect(byLabel(rows, "Preferred name")).toMatchObject({ filled: true, outcome: "ALREADY_FILLED" });

    const summary = eventsOf(events, "greenhouse.summary");
    expect(summary).toHaveLength(1);
    const counts: Payload = { ...summary[0] };
    delete counts.event;
    expect(Object.values(counts).reduce((a, b) => Number(a) + Number(b), 0)).toBe(rows.length);
    expect(counts.FILLED).toBeGreaterThan(0);
  });

  it("labels are whitespace-collapsed and capped at 90 chars", async () => {
    const long = `Question ${"word   ".repeat(40)}`;
    const specs = fields();
    specs.push({ selector: "#long", label: long, kind: "textarea", required: false });
    const { fake, ctx, events } = setup(specs);
    await drive(createGreenhouseFiller(fast).run(ctx), finish(fake));
    const labels = eventsOf(events, "greenhouse.field").map((r) => String(r.label));
    expect(labels.every((l) => l.length <= 90 && !/\s{2}/.test(l))).toBe(true);
    expect(labels.some((l) => l.startsWith("Question word word") && l.length === 90)).toBe(true);
  });

  it("NO_OPTION carries optionsSeen/optionsSample (capped, never the wanted value)", async () => {
    const menu = ["Maybe", `Option ${"x".repeat(60)}`, "C", "D", "E", "F"];
    const specs = fields().map((s) => (s.selector === "#question_2" ? { ...s, menu } : s));
    const { fake, ctx, events } = setup(specs);
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#question_2");
      finish(fake)(h);
    });
    const row = byLabel(eventsOf(events, "greenhouse.field"), "Are you legally authorized to work in the United States?");
    expect(row.outcome).toBe("DEGRADED:NO_OPTION");
    expect(row.optionsSeen).toBe(6);
    const sample = row.optionsSample as string[];
    expect(sample).toHaveLength(4);
    expect(sample[0]).toBe("Maybe");
    expect(sample.every((t) => t.length <= 40)).toBe(true);
    // Non-combobox failures carry no option info.
    expect(eventsOf(events, "greenhouse.field").filter((r) => r.outcome !== "DEGRADED:NO_OPTION").every((r) => !("optionsSeen" in r))).toBe(true);
  });

  it("covers NEEDS_HUMAN_MAPPER, RESUME_MISSING and DEGRADED:NOT_STUCK outcomes", async () => {
    const specs = fields().map((s) => (s.selector === "#last_name" ? { ...s, refuseInput: true } : s));
    specs.push({ selector: "#question_7", label: "Why do you want to work here?", kind: "textarea", required: true });
    const { fake, ctx, events } = setup(specs, { resume: null });
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") {
        fake.humanFills("#last_name", "h");
        fake.humanFills("#question_7", "h");
        fake.humanFills("#resume");
      }
      finish(fake)(h);
    });
    const rows = eventsOf(events, "greenhouse.field");
    expect(byLabel(rows, "Why do you want to work here?").outcome).toBe("NEEDS_HUMAN_MAPPER");
    expect(byLabel(rows, "Resume/CV").outcome).toBe("RESUME_MISSING");
    expect(byLabel(rows, "Last Name *").outcome).toBe("DEGRADED:NOT_STUCK");
  });

  it("no logged payload contains the candidate's name, email, phone or LinkedIn URL", async () => {
    const specs = fields().map((s) => (s.selector === "#question_2" ? { ...s, menu: ["Maybe"] } : s));
    const { fake, ctx, events } = setup(specs);
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#question_2");
      finish(fake)(h);
    });
    const { basics } = resumeData;
    const candidateValues = [
      ...basics.fullName.split(" "),
      basics.fullName,
      basics.email,
      basics.phone,
      ...basics.links.map((l) => l.url),
      ...basics.links.map((l) => l.url.replace(/^https?:\/\//, "")),
    ];
    const logged = events.join("\n");
    expect(eventsOf(events, "greenhouse.field").length).toBeGreaterThan(0);
    for (const v of candidateValues) expect(logged).not.toContain(v);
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

const eventsNamed = (events: string[], name: string): Record<string, unknown>[] =>
  events.map((e) => JSON.parse(e) as Record<string, unknown>).filter((e) => e.event === name);
const finishAt = (fake: ReturnType<typeof setup>["fake"]) => (h: Human) => {
  if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
};

describe("settle before filling", () => {
  it("waits for load, then networkidle, pauses via the injected sleep, and logs settled", async () => {
    const { fake, ctx, events } = setup();
    const states: string[] = [];
    const sleeps: number[] = [];
    fake.page.waitForLoadState = async (st) => void states.push(st ?? "");
    await drive(createGreenhouseFiller({ ...fast, settlePauseMs: 123, sleep: async (ms) => void sleeps.push(ms) }).run(ctx), finishAt(fake));
    expect(states).toEqual(["domcontentloaded", "load", "networkidle"]);
    expect(sleeps).toContain(123);
    expect(eventsNamed(events, "greenhouse.settle")).toEqual([{ event: "greenhouse.settle", settled: true }]);
  });

  it("a networkidle that never arrives is bounded: the run continues and logs settled=false", async () => {
    const { fake, ctx, events } = setup();
    fake.page.waitForLoadState = (st) => (st === "networkidle" ? new Promise<void>(() => undefined) : Promise.resolve());
    const steps = await drive(createGreenhouseFiller({ ...fast, settleIdleMs: 15 }).run(ctx), finishAt(fake));
    expect(kinds(steps)).toContain("SUBMITTED");
    expect(eventsNamed(events, "greenhouse.settle")).toEqual([{ event: "greenhouse.settle", settled: false }]);
  });

  it("a rejected wait (Playwright timeout) also counts as not settled, not as a failure", async () => {
    const { fake, ctx, events } = setup();
    fake.page.waitForLoadState = (st) => (st === "load" ? Promise.reject(new Error("timeout")) : Promise.resolve());
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    expect(eventsNamed(events, "greenhouse.settle")[0]?.settled).toBe(false);
  });
});

describe("verify and refill", () => {
  const outcomeOf = (events: string[], label: string) => eventsNamed(events, "greenhouse.field").find((r) => r.label === label)?.outcome;

  it("values wiped by a hydration reset are refilled once and end as FILLED", async () => {
    const { fake, ctx, events } = setup(fields(), {}, new AbortController(), { hydrationReset: true });
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    expect(fake.values.get("#first_name")).toBe("Zelda");
    expect(fake.values.get("#email")).toBe("zelda.q@example.test");
    expect(fake.values.get("#question_3")).toBe("No");
    expect(outcomeOf(events, "First Name *")).toBe("FILLED");
    expect(outcomeOf(events, "Are you legally authorized to work in the United States?")).toBe("FILLED");
    const refill = eventsNamed(events, "greenhouse.refill");
    expect(refill).toHaveLength(1);
    expect(refill[0]?.count).toBeGreaterThanOrEqual(4);
    expect(fake.actions.filter((a) => a.type === "fill" && a.selector === "#first_name")).toHaveLength(2); // once + one refill
  });

  it("no loss -> refill count 0 and no second fill", async () => {
    const { fake, ctx, events } = setup();
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    expect(eventsNamed(events, "greenhouse.refill")).toEqual([{ event: "greenhouse.refill", count: 0 }]);
    expect(fake.actions.filter((a) => a.type === "fill" && a.selector === "#first_name")).toHaveLength(1);
  });

  it("a field that stays lost after the single refill -> DEGRADED:NOT_STUCK and an UNKNOWN_FIELD handoff", async () => {
    const specs = fields().map((s) => (s.selector === "#email" ? { ...s, alwaysLost: true } : s));
    const { fake, ctx, events } = setup(specs);
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#email", "h@example.test");
      finishAt(fake)(h);
    });
    expect(kinds(steps)).toContain("UNKNOWN_FIELD");
    expect(outcomeOf(events, "Email *")).toBe("DEGRADED:NOT_STUCK");
    expect(fake.actions.filter((a) => a.type === "fill" && a.selector === "#email")).toHaveLength(2); // exactly one refill
    expect(eventsNamed(events, "greenhouse.refill")[0]?.count).toBe(1);
  });
});

describe("education, country and location fields", () => {
  const eduResume: ResumeData = {
    ...resumeData,
    basics: { ...resumeData.basics, location: { city: "Wilmington", region: "NC", country: "USA" } },
    education: [{ institution: "University of North Carolina Wilmington", degree: "B.S.", field: "Computer Science", startDate: "2023-08", endDate: "2026-12" }],
  };
  const eduAnswers = buildCandidateAnswers(eduResume, {});
  const form = (): FakeFieldSpec[] => [
    { selector: "#country", label: "Country *", kind: "combobox", required: true, menu: ["Canada +1", "United States +1", "United States Minor Outlying Islands +1"] },
    { selector: "#loc", label: "Location (City)*", kind: "text", required: true, menu: ["Wilmington, North Carolina, USA"] },
    { selector: "#school", label: "School *", kind: "combobox", required: true, menu: ["University of North Carolina at Charlotte", "University of North Carolina at Wilmington"] },
    { selector: "#degree", label: "Degree *", kind: "combobox", required: true, menu: ["Associate's Degree", "Bachelor's Degree", "Master's Degree"] },
    { selector: "#disc", label: "Discipline *", kind: "combobox", required: true, menu: ["Biology", "Computer Science"] },
    { selector: "#sm", label: "Start date month *", kind: "combobox", required: true, menu: ["August", "September"] },
    { selector: "#sy", label: "Start date year *", kind: "text", required: true },
    { selector: "#em", label: "End date month *", kind: "combobox", required: true, menu: ["December"] },
    { selector: "#ey", label: "End date year *", kind: "text", required: true },
  ];

  it("fills country, school, degree, discipline, dates and the city suggestion; never touches Locate me / Add another", async () => {
    const { fake, ctx } = setup(form(), { answers: eduAnswers });
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    const picked = fake.actions.filter((a) => a.type === "click").map((a) => a.detail);
    expect(picked).toEqual(
      expect.arrayContaining(["United States +1", "Wilmington, North Carolina, USA", "University of North Carolina at Wilmington", "Bachelor's Degree", "Computer Science", "August", "December"]),
    );
    expect(fake.values.get("#sy")).toBe("2023");
    expect(fake.values.get("#ey")).toBe("2026");
    expect(fake.values.get("#loc")).toBe("Wilmington, NC");
    for (const a of fake.actions) expect(`${a.selector} ${a.detail ?? ""}`).not.toMatch(/locate me|add another|autofill/i);
  });

  it("School/Degree pick from their own visible menu even though a hidden phone-country option list exists", async () => {
    const { fake, ctx } = setup(form(), { answers: eduAnswers });
    // Sanity: the unfiltered query would see the country list (the real-world bug); resolveOwnMenu must not.
    const unfiltered = await fake.page.locator('[role="option"]').allTextContents();
    expect(unfiltered).toEqual(expect.arrayContaining([...HIDDEN_COUNTRY_OPTIONS]));

    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    const picked = fake.actions.filter((a) => a.type === "click").map((a) => a.detail ?? "");
    expect(picked).toEqual(expect.arrayContaining(["University of North Carolina at Wilmington", "Bachelor's Degree"]));
    expect(picked.filter((d) => HIDDEN_COUNTRY_OPTIONS.includes(d))).toEqual([]);
    expect(fake.actions.filter((a) => a.type === "click").every((a) => a.selector !== '[role="option"]')).toBe(true);
  });

  it("with zero visible options a combobox degrades to NO_OPTION with optionsSeen 0", async () => {
    const specs = form().map((s) => (s.selector === "#school" ? { ...s, menu: [] } : s));
    const { fake, ctx, events } = setup(specs, { answers: eduAnswers });
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#school");
      finishAt(fake)(h);
    });
    const row = eventsNamed(events, "greenhouse.field").find((r) => r.label === "School *");
    expect(row?.outcome).toBe("DEGRADED:NO_OPTION");
    expect(row).toMatchObject({ optionsSeen: 0 });
  });

  it("a required city input with no suggestions keeps the typed text and goes to the human", async () => {
    const specs = form().map((s) => (s.selector === "#loc" ? { ...s, menu: undefined } : s));
    const { fake, ctx, events } = setup(specs, { answers: eduAnswers });
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#loc", "Wilmington, NC");
      finishAt(fake)(h);
    });
    expect(kinds(steps)).toContain("UNKNOWN_FIELD");
    expect(fake.values.get("#loc")).toBe("Wilmington, NC");
    expect(eventsNamed(events, "greenhouse.field").find((r) => r.label === "Location (City)*")?.outcome).toBe("DEGRADED:NO_OPTION");
  });
});

describe("option lookup is scoped to the combobox being filled", () => {
  const eduResume: ResumeData = {
    ...resumeData,
    education: [{ institution: "University of North Carolina Wilmington", degree: "B.S.", field: "Computer Science", startDate: "2023-08", endDate: "2026-12" }],
  };
  const eduAnswers = buildCandidateAnswers(eduResume, {});
  const degree: FakeFieldSpec = { selector: "#degree", label: "Degree *", kind: "combobox", required: true, menu: ["Associate's Degree", "Bachelor's Degree", "Master's Degree"] };
  const disc: FakeFieldSpec = { selector: "#disc", label: "Discipline *", kind: "combobox", required: true, menu: ["Biology", "Computer Science"] };
  const school: FakeFieldSpec = { selector: "#school", label: "School *", kind: "combobox", required: true, menu: ["University of North Carolina at Wilmington"] };
  const clicked = (fake: { actions: { type: string; detail?: string }[] }) => fake.actions.filter((a) => a.type === "click").map((a) => a.detail ?? "");

  it("Discipline picks from its own menu while the Degree menu is still visible", async () => {
    const { fake, ctx } = setup([{ ...degree, ignoresBlur: true }, disc], { answers: eduAnswers });
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    expect(clicked(fake)).toEqual(["Bachelor's Degree", "Computer Science"]);
    expect(await fake.page.locator('[role="option"]').allTextContents()).toContain("Associate's Degree"); // the stale menu was really on screen
  });

  it("School never clicks a phone-country option even when that list is visible", async () => {
    const { fake, ctx } = setup([school, degree], { answers: eduAnswers }, new AbortController(), { phoneListVisible: true });
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    expect(clicked(fake)).toEqual(["University of North Carolina at Wilmington", "Bachelor's Degree"]);
    expect(clicked(fake).filter((d) => HIDDEN_COUNTRY_OPTIONS.includes(d))).toEqual([]);
  });

  it("falls back to the input's react-select container when aria-controls is absent", async () => {
    const specs = [degree, disc].map((s) => ({ ...s, noAriaControls: true }));
    const { fake, ctx } = setup(specs, { answers: eduAnswers }, new AbortController(), { phoneListVisible: true });
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    expect(clicked(fake)).toEqual(["Bachelor's Degree", "Computer Science"]);
  });

  it("never falls back to page-global options: no aria-controls and no container -> NO_OPTION, optionsSeen 0", async () => {
    const specs = [degree, { ...disc, noAriaControls: true, noContainer: true }];
    const { fake, ctx, events } = setup(specs, { answers: eduAnswers }, new AbortController(), { phoneListVisible: true });
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#disc");
      finishAt(fake)(h);
    });
    expect(clicked(fake)).toEqual(["Bachelor's Degree"]);
    const row = eventsNamed(events, "greenhouse.field").find((r) => r.label === "Discipline *");
    expect(row).toMatchObject({ outcome: "DEGRADED:NO_OPTION", optionsSeen: 0 });
  });

  it("zero own options while another menu is visible -> NO_OPTION with optionsSeen 0", async () => {
    const { fake, ctx, events } = setup([degree, { ...disc, menu: [] }], { answers: eduAnswers });
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#disc");
      finishAt(fake)(h);
    });
    expect(clicked(fake)).toEqual(["Bachelor's Degree"]);
    expect(eventsNamed(events, "greenhouse.field").find((r) => r.label === "Discipline *")).toMatchObject({ outcome: "DEGRADED:NO_OPTION", optionsSeen: 0 });
  });

  describe("resolveOwnMenu ownership", () => {
    const probeOf = async (spec: FakeFieldSpec, others: FakeFieldSpec[] = [degree]) => {
      const fake = createFakeGreenhousePage([...others, spec], { phoneListVisible: true });
      for (const o of others) await typeInto(fake.page.locator(o.selector), "x"); // their menus stay open (stale)
      await typeInto(fake.page.locator(spec.selector), "x");
      const raw = await fake.page.evaluate(resolveOwnMenu, { inputSelector: spec.selector, optionSelectors: MENU_OPTION_SELECTORS });
      return { fake, probe: menuProbeShape.parse(raw) };
    };
    const menuProbeShape = z.object({ texts: z.array(z.string()), via: z.string(), diag: z.object({ expanded: z.string().nullable(), hasControls: z.boolean(), hasActiveDesc: z.boolean(), inputId: z.string(), ancestorClasses: z.array(z.string()) }) });

    it("aria-controls path returns only its own options", async () => {
      const { probe } = await probeOf(disc);
      expect(probe).toMatchObject({ via: "controls", texts: ["Biology", "Computer Science"] });
      expect(probe.diag.hasControls).toBe(true);
    });
    it("activedescendant path", async () => {
      const { probe } = await probeOf({ ...disc, noAriaControls: true, activeDescendant: true });
      expect(probe).toMatchObject({ via: "activedescendant", texts: ["Biology", "Computer Science"] });
    });
    it("ancestor path", async () => {
      const { probe } = await probeOf({ ...disc, noAriaControls: true });
      expect(probe).toMatchObject({ via: "ancestor", texts: ["Biology", "Computer Science"] });
      expect(probe.diag.hasControls).toBe(false);
    });
    it("react-select instance path", async () => {
      const { probe } = await probeOf({ ...disc, noAriaControls: true, noContainer: true, reactSelectInstance: true });
      expect(probe).toMatchObject({ via: "instance", texts: ["Biology", "Computer Science"] });
      expect(probe.diag.inputId).toMatch(/^react-select-\d+-input$/);
    });
    it("unresolvable -> none with no options (never page-global)", async () => {
      const { probe } = await probeOf({ ...disc, noAriaControls: true, noContainer: true });
      expect(probe).toMatchObject({ via: "none", texts: [] });
      expect(probe.diag.inputId).toBe("other");
    });
  });

  it("an async menu that changes once is only accepted after it stabilizes", async () => {
    const fake = createFakeGreenhousePage([{ ...degree, asyncMenu: { emptyPolls: 2, transient: ["Bachelor's Degree"] } }]);
    const actor = new GuardedActor(fake.page, { fieldTimeoutMs: 2000, optionWaitMs: 1000, sleep: async () => undefined });
    await actor.pickComboboxOption("#degree", "Bachelor's Degree", []);
    // The transient one-item menu would have made this index 0; the settled menu has it at index 1.
    expect(fake.actions.filter((a) => a.type === "click")).toEqual([{ type: "click", selector: '[data-applyos-opt="1"]', detail: "Bachelor's Degree" }]);
  });

  /** Date.now() and the actor's sleep share one fake clock, so settle times are exact. */
  async function onFakeClock(spec: FakeFieldSpec, work: (actor: GuardedActor, fake: ReturnType<typeof createFakeGreenhousePage>) => Promise<void>) {
    let now = 0;
    const spy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      const fake = createFakeGreenhousePage([spec]);
      await work(new GuardedActor(fake.page, { fieldTimeoutMs: 2000, optionWaitMs: 4000, sleep: async (ms) => void (now += ms) }), fake);
    } finally {
      spy.mockRestore();
    }
  }

  it("waits through a remote search's stale 'No options' and 'Loading...' before judging the results", async () => {
    const wilmington = ["Wilmington College", "University of North Carolina - Wilmington", "Wilmington University"];
    const queries = new Set<string>();
    const remoteMenu: FakeFieldSpec["remoteMenu"] = (query, poll) => {
      queries.add(query);
      if (query !== "Wilmington" || poll <= 2) return { noOptions: true };
      return poll <= 4 ? { loading: true } : { texts: wilmington };
    };
    await onFakeClock({ ...school, remoteMenu }, async (actor, fake) => {
      await actor.pickComboboxOption("#school", "UNC Wilmington", [], { alt: ["University of North Carolina Wilmington"] });
      expect(clicked(fake)).toEqual(["University of North Carolina - Wilmington"]);
    });
    expect([...queries].filter((q) => q !== "")).toEqual(["UNC Wilmington", "University of North Carolina Wilmington", "Wilmington"]);
  });

  it("re-matches when a settled list that matched nothing is replaced on one more look", async () => {
    const remoteMenu: FakeFieldSpec["remoteMenu"] = (_query, poll) => ({ texts: poll <= 3 ? ["Old Result College"] : ["Other College", "Duke University"] });
    await onFakeClock({ ...school, remoteMenu }, async (actor, fake) => {
      await actor.pickComboboxOption("#school", "Duke University", []);
      expect(clicked(fake)).toEqual(["Duke University"]);
      expect(fake.actions.filter((a) => a.type === "type")).toHaveLength(1);
    });
  });

  it("NO_OPTION emits menu_probe with structure only (no option texts, no values)", async () => {
    const { fake, ctx, events } = setup([degree, { ...disc, noAriaControls: true, noContainer: true }], { answers: eduAnswers });
    await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") fake.humanFills("#disc");
      finishAt(fake)(h);
    });
    const probes = eventsNamed(events, "greenhouse.menu_probe");
    expect(probes).toHaveLength(1);
    expect(probes[0]).toMatchObject({ label: "Discipline *", via: "none", hasControls: false, hasActiveDesc: false, inputId: "other" });
    expect(Array.isArray(probes[0]?.ancestorClasses)).toBe(true);
    const line = JSON.stringify(probes[0]);
    expect(line).not.toMatch(/Computer Science|Biology|Bachelor|Zelda|Quimby/);
  });

  it("an option whose text looks like a submit control is never clicked", async () => {
    const fake = createFakeGreenhousePage([{ selector: "#x", label: "X", kind: "combobox", required: true, menu: ["Submit application"] }]);
    const actor = new GuardedActor(fake.page, { fieldTimeoutMs: 2000, optionWaitMs: 100, sleep: async () => undefined });
    await expect(actor.pickComboboxOption("#x", "Submit application", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(fake.actions.filter((a) => a.type === "click")).toEqual([]);
  });

  it("a click that leaves the field without a value is NOT_STUCK", async () => {
    const fake = createFakeGreenhousePage([{ ...degree, clickDoesNotStick: true }]);
    const actor = new GuardedActor(fake.page, { fieldTimeoutMs: 2000, optionWaitMs: 100, sleep: async () => undefined });
    await expect(actor.pickComboboxOption("#degree", "Bachelor's Degree", [])).rejects.toMatchObject({ code: "NOT_STUCK" });
  });

  it("a combobox with 3 alt candidates does not TIMEOUT when each candidate waits the full optionWaitMs", async () => {
    // Real clock: the first 3 candidates each poll an empty menu for the whole optionWaitMs; the 4th finds its option.
    // The old flat budget (fieldTimeoutMs 100 < 3 x 120) would have timed out.
    const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
    const fake = createFakeGreenhousePage([{ ...degree, emptyFills: 3 }]);
    const actor = new GuardedActor(fake.page, { fieldTimeoutMs: 100, optionWaitMs: 120, sleep: realSleep });
    await actor.pickComboboxOption("#degree", "Nope", [], { alt: ["Nada", "Zilch", "Bachelor's Degree"] });
    expect(clicked(fake)).toEqual(["Bachelor's Degree"]);
  });
});

describe("common application answers", () => {
  const sponsorship = (): FakeFieldSpec[] => [
    ...fields().filter((x) => x.selector !== "#question_3"),
    { selector: "#question_5", label: "Do you require immigration sponsorship to work for Acme in the United States? *", kind: "combobox", required: true, menu: ["Yes", "No"] },
    { selector: "#question_6", label: "Which U.S. State or Canadian Province do you reside in? *", kind: "combobox", required: true, menu: ["North Carolina", "Ohio"] },
  ];
  const saved = buildCandidateAnswers(resumeData, { workAuthorization: "US citizen" }, {
    authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false,
    residenceState: "North Carolina", referralSource: null, pronouns: null, previouslyEmployedAtEmployer: null, inOfficeOk: null, is18OrOlder: null, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [], openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null, referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: false, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
  });

  it("fills required sponsorship and state comboboxes when saved", async () => {
    const { fake, ctx } = setup(sponsorship(), { answers: saved });
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "FINAL_REVIEW") fake.setUrl("https://job-boards.greenhouse.io/acme/jobs/1/confirmation");
    });
    expect(kinds(steps)).not.toContain("UNKNOWN_FIELD");
    expect(fake.actions).toContainEqual({ type: "click", selector: expect.stringMatching(OPT_CLICK), detail: "No" });
    expect(fake.actions).toContainEqual({ type: "click", selector: expect.stringMatching(OPT_CLICK), detail: "North Carolina" });
  });

  it("hands the same required questions to the human when nothing is saved", async () => {
    const unsaved = buildCandidateAnswers(resumeData, { workAuthorization: "US citizen" });
    const { fake, ctx } = setup(sponsorship(), { answers: unsaved });
    let handedOver = false;
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), (h) => {
      if (h.reason === "UNKNOWN_FIELD") {
        handedOver = true;
        fake.humanFills("#question_5");
        fake.humanFills("#question_6");
      }
      if (h.reason === "FINAL_REVIEW") fake.setUrl("https://job-boards.greenhouse.io/acme/jobs/1/confirmation");
    });
    expect(handedOver).toBe(true);
    expect(kinds(steps)).toContain("UNKNOWN_FIELD");
    expect(fake.actions.filter((a) => a.type === "click" && a.detail === "North Carolina")).toEqual([]);
  });
});

describe("real Greenhouse (Affirm) option lists: react-select substring filtering", () => {
  const DEGREES = ["Associate's Degree", "Bachelor's Degree", "Master's Degree", "Master of Business Administration (M.B.A.)", "Doctor of Medicine (M.D.)", "Doctor of Philosophy (Ph.D.)", "Juris Doctor (J.D.)", "High School", "Other"];
  const DISCIPLINES = ["Accounting", "Biology", "Computer Engineering", "Computer Science", "Engineering", "Information Systems", "Mathematics"];
  const SCHOOLS = ["University of North Carolina - Charlotte", "University of North Carolina - Wilmington", "Wilmington College", "Wilmington University", "Duke University"];
  const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const COUNTRIES = ["Afghanistan +93", "Canada +1", "United States +1", "United States Minor Outlying Islands +1"];
  const PRONOUNS = ["He/him/his", "She/her/hers", "They/them/theirs", "My pronouns are not listed", "I prefer not to say", "I prefer to self describe"];
  const STATES = ["Alabama", "North Carolina", "South Carolina"];
  const SOURCES = ["Affirm blog", "Glassdoor", "Indeed", "LinkedIn", "The Muse", "Other"];
  const CITIES = ["Wilmington, Delaware, United States", "Wilmington, North Carolina, United States"];

  const real = { ...fast, fieldTimeoutMs: 3000, optionWaitMs: 1500 };
  const combo = (fieldId: string, label: string, allOptions: string[], extra: Partial<FakeFieldSpec> = {}): FakeFieldSpec => ({
    selector: `#${fieldId}`, fieldId, label, kind: "combobox", required: true, allOptions, ...extra,
  });
  const clicked = (fake: { actions: { type: string; detail?: string }[] }) => fake.actions.filter((a) => a.type === "click").map((a) => a.detail ?? "");
  const actorFor = (fake: ReturnType<typeof createFakeGreenhousePage>) => new GuardedActor(fake.page, { fieldTimeoutMs: 3000, optionWaitMs: 1500, sleep: async () => undefined });

  const resumeEdu: ResumeData = {
    ...resumeData,
    education: [{ institution: "University of North Carolina Wilmington", degree: "Bachelor of Science", field: "Computer Science (Digital Arts concentration)", startDate: "2023-08", endDate: "2026-12" }],
  };
  const saved = buildCandidateAnswers(resumeEdu, { workAuthorization: "US citizen" }, {
    authorizedToWorkUS: true, needsSponsorshipNow: false, needsSponsorshipFuture: false,
    residenceState: "North Carolina", referralSource: "LinkedIn", pronouns: "he/him", previouslyEmployedAtEmployer: null, inOfficeOk: null, is18OrOlder: null, preferredCodingLanguage: null, languages: [], offerDeadline: null, locationPreferences: [], openToAnyLocation: false, engineeringInterests: [], governmentOfficial: null, relativeOfGovernmentOfficial: null, conflictOfInterest: null, referredBySeniorLeader: null, aiToolsUsage: null, autoAcknowledge: false, autoAcceptArbitration: false, eSignatureName: null, autoESign: false, usCitizen: null, citizenshipCountries: [], residencyAfterCitizenship: null, heldH1B: null, nonCompete: null, futureOpportunities: null, noOutsideApplications: null,
  });
  const form = (): FakeFieldSpec[] => [
    combo("country", "Country *", COUNTRIES),
    combo("candidate-location", "Location (City) *", CITIES),
    combo("school--0", "School *", SCHOOLS, { asyncMenu: { emptyPolls: 2, transient: [] } }),
    combo("degree--0", "Degree *", DEGREES),
    combo("discipline--0", "Discipline *", DISCIPLINES),
    combo("start-month--0", "Start date month *", MONTH_NAMES),
    combo("end-month--0", "End date month *", MONTH_NAMES),
    combo("pronouns", "Pronouns", PRONOUNS, { required: false }),
    combo("question_1", "Which U.S. State or Canadian Province do you reside in? *", STATES),
    combo("question_2", "How did you first learn about Affirm? *", SOURCES),
    combo("question_3", "Will you now or in the future require sponsorship? *", ["Yes", "No"]),
  ];

  it("fills a whole Affirm-style form from the real option texts, in their own menus only", async () => {
    const { fake, ctx } = setup(form(), { answers: saved }, new AbortController(), { phoneListVisible: true });
    const steps = await drive(createGreenhouseFiller(real).run(ctx), finishAt(fake));
    expect(kinds(steps)).not.toContain("UNKNOWN_FIELD");
    expect(clicked(fake)).toEqual([
      "United States +1", "Wilmington, North Carolina, United States", "University of North Carolina - Wilmington", "Bachelor's Degree",
      "Computer Science", "August", "December", "He/him/his", "North Carolina", "LinkedIn", "No",
    ]);
    expect(clicked(fake).filter((d) => HIDDEN_COUNTRY_OPTIONS.includes(d))).toEqual([]);
  });

  it("School: the full profile name matches nothing ('No options'), so the 'Wilmington' fallback query is used", async () => {
    const fake = createFakeGreenhousePage([combo("school--0", "School", SCHOOLS, { asyncMenu: { emptyPolls: 2, transient: [] } })]);
    await actorFor(fake).pickComboboxOption("#school--0", "University of North Carolina Wilmington", []);
    expect(clicked(fake)).toEqual(["University of North Carolina - Wilmington"]);
    expect(fake.lastTyped()).toBe("Wilmington");
  });

  it.each([["Bachelor of Science"], ["Bachelors"], ["Bachelor"]])("Degree %s -> Bachelor's Degree", async (wanted) => {
    const fake = createFakeGreenhousePage([combo("degree--0", "Degree", DEGREES)]);
    await actorFor(fake).pickComboboxOption("#degree--0", wanted, [], { match: "contains" });
    expect(clicked(fake)).toEqual(["Bachelor's Degree"]);
  });

  it("pronouns 'he/him' -> 'He/him/his', never 'She/her/hers'", async () => {
    const fake = createFakeGreenhousePage([combo("pronouns", "Pronouns", PRONOUNS)]);
    await actorFor(fake).pickComboboxOption("#pronouns", "he/him", [], { alt: ["He/Him/His", "He"], match: "contains" });
    expect(clicked(fake)).toEqual(["He/him/his"]);
  });

  it("a wanted text that occurs nowhere ends in NO_OPTION, reports the whole list and clicks nothing", async () => {
    const fake = createFakeGreenhousePage([combo("pronouns", "Pronouns", PRONOUNS)]);
    await actorFor(fake).pickComboboxOption("#pronouns", "she/her", [], { alt: ["She/Her/Hers"], match: "contains" });
    expect(clicked(fake)).toEqual(["She/her/hers"]);
    const none = createFakeGreenhousePage([combo("pronouns", "Pronouns", PRONOUNS)]);
    await expect(actorFor(none).pickComboboxOption("#pronouns", "Zebra", [])).rejects.toMatchObject({ code: "NO_OPTION", optionsSeen: 6 });
    expect(clicked(none)).toEqual([]);
  });

  it("Discipline never reads a stale Degree menu (its own menu is empty -> NO_OPTION, not a Degree option)", async () => {
    const fake = createFakeGreenhousePage([combo("degree--0", "Degree", DEGREES), combo("discipline--0", "Discipline", DISCIPLINES)], { phoneListVisible: true });
    await actorFor(fake).pickComboboxOption("#degree--0", "Bachelor's Degree", []);
    await expect(actorFor(fake).pickComboboxOption("#discipline--0", "Bachelor's Degree", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(clicked(fake)).toEqual(["Bachelor's Degree"]);
  });

  it("Location: 'City, State' first; a city-only menu entry is not accepted for the wrong state", async () => {
    const fake = createFakeGreenhousePage([combo("candidate-location", "Location (City)", CITIES)]);
    await actorFor(fake).pickComboboxOption("#candidate-location", "Wilmington, North Carolina", []);
    expect(clicked(fake)).toEqual(["Wilmington, North Carolina, United States"]);
    const only = createFakeGreenhousePage([combo("candidate-location", "Location (City)", ["Wilmington, Delaware, United States"])]);
    await expect(actorFor(only).pickComboboxOption("#candidate-location", "Wilmington, North Carolina", [])).rejects.toMatchObject({ code: "NO_OPTION" });
  });

  it("resolveOwnMenu resolves through the field id when aria-controls is absent (instance strategy)", async () => {
    const spec = combo("degree--0", "Degree", DEGREES, { noAriaControls: true, noContainer: true });
    const fake = createFakeGreenhousePage([spec], { phoneListVisible: true });
    await typeInto(fake.page.locator(spec.selector), "Bachelor");
    const raw = z.object({ texts: z.array(z.string()), via: z.string(), noOptions: z.boolean() }).parse(await fake.page.evaluate(resolveOwnMenu, { inputSelector: spec.selector, optionSelectors: MENU_OPTION_SELECTORS }));
    expect(raw).toEqual({ texts: ["Bachelor's Degree"], via: "instance", noOptions: false });
  });
});

describe("react-select typing (fill() does not open the menu)", () => {
  const actorFor = (fake: ReturnType<typeof createFakeGreenhousePage>) => new GuardedActor(fake.page, { fieldTimeoutMs: 3000, optionWaitMs: 1500, sleep: async () => undefined });
  const yesNo = (): FakeFieldSpec => ({ selector: "#yn", label: "Do you require sponsorship?", kind: "combobox", required: true, allOptions: ["Yes", "No"] });

  it("(a) fill alone yields no options and a closed menu (regression guard)", async () => {
    const spec = yesNo();
    const fake = createFakeGreenhousePage([spec]);
    await fake.page.locator(spec.selector).fill("No");
    const raw = z.object({ texts: z.array(z.string()), diag: z.object({ expanded: z.string().nullable() }) }).parse(await fake.page.evaluate(resolveOwnMenu, { inputSelector: spec.selector, optionSelectors: MENU_OPTION_SELECTORS }));
    expect(raw.texts).toEqual([]);
    expect(raw.diag.expanded).toBe("false");
  });

  it("(b) a Yes/No question picks No by clicking, clearing and typing", async () => {
    const fake = createFakeGreenhousePage([yesNo()]);
    await actorFor(fake).pickComboboxOption("#yn", "No", []);
    expect(fake.actions.filter((a) => a.type === "click")).toEqual([{ type: "click", selector: expect.stringMatching(OPT_CLICK), detail: "No" }]);
    expect(fake.actions.map((a) => a.type).slice(0, 4)).toEqual(["open", "press", "press", "type"]);
    expect(fake.actions.some((a) => a.type === "fill")).toBe(false);
  });

  it("(c) press() refuses every key except select-all and Backspace", async () => {
    const fake = createFakeGreenhousePage([yesNo()]);
    const actor = actorFor(fake);
    for (const key of ["Enter", "Tab", "Escape", "ArrowDown", "a", "Control+a", "Shift+Backspace"]) {
      await expect(actor.pressKey("#yn", key)).rejects.toMatchObject({ code: "REFUSED" });
    }
    expect(fake.actions.some((a) => a.type === "press")).toBe(false);
    await actor.pressKey("#yn", "Backspace");
    await actor.pressKey("#yn", "ControlOrMeta+a");
    expect(fake.actions.filter((a) => a.type === "press").map((a) => a.detail)).toEqual(["Backspace", "ControlOrMeta+a"]);
  });

  it("(d) Enter and Tab are never pressed on a failed search either, and the search is cleared", async () => {
    const fake = createFakeGreenhousePage([yesNo()]);
    await expect(actorFor(fake).pickComboboxOption("#yn", "Maybe", [])).rejects.toMatchObject({ code: "NO_OPTION" });
    expect(fake.actions.some((a) => a.type === "press" && a.detail !== "ControlOrMeta+a" && a.detail !== "Backspace")).toBe(false);
    expect(fake.lastTyped()).toBe("");
  });
});

describe("company page embedding Greenhouse (gh_jid)", () => {
  const COMPANY = "https://careers.example.com/jobs/8072244?gh_jid=8072244";
  const EMBED = "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=8072244";
  const IFRAME = 'iframe[src*="greenhouse.io/embed/job_app"]';

  function company() {
    const { fake, ctx } = setup();
    const visited: string[] = [];
    const goto = fake.page.goto.bind(fake.page);
    fake.page.goto = async (u) => {
      visited.push(u);
      return goto(u);
    };
    return { fake, visited, ctx: { ...ctx, jobUrl: COMPANY } };
  }
  const finish = (fake: ReturnType<typeof company>["fake"]) => (h: Human) => {
    if (h.reason === "FINAL_REVIEW") fake.setUrl("https://job-boards.greenhouse.io/embed/job_app/confirmation");
  };

  it("reads the board from the document without clicking, then fills the embed form", async () => {
    const { fake, ctx, visited } = company();
    fake.state.html = '<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>';
    const steps = await drive(createGreenhouseFiller(fast).run(ctx), finish(fake));
    expect(visited).toEqual([COMPANY, EMBED]);
    expect(kinds(steps)).toContain("FINAL_REVIEW");
    expect(fake.values.get("#first_name")).toBe("Zelda");
    expect(fake.actions.filter((a) => a.type === "click").every((a) => isOptionClickSelector(a.selector))).toBe(true);
  });

  it("clicks the page's Apply once and reads the injected iframe", async () => {
    const { fake, ctx, visited } = company();
    fake.state.applyControl = true;
    let injected = false;
    const locate = fake.page.locator.bind(fake.page);
    fake.page.locator = (sel) => {
      if (sel !== IFRAME) {
        const l = locate(sel);
        if (sel !== '[data-applyos-apply="1"]') return l;
        return { ...l, click: async () => { injected = true; await l.click(); } };
      }
      const frame = { ...locate(sel), count: async () => (injected ? 1 : 0), getAttribute: async () => "https://job-boards.greenhouse.io/embed/job_app?for=acme&token=999" };
      return { ...frame, nth: () => frame };
    };
    await drive(createGreenhouseFiller(fast).run(ctx), finish(fake));
    expect(visited).toEqual([COMPANY, EMBED]); // the token is the page's gh_jid
    expect(fake.actions.filter((a) => a.selector === '[data-applyos-apply="1"]')).toHaveLength(1);
  });

  it("keeps the queued link's gh_jid when the site redirects to its own job path", async () => {
    const { fake, ctx, visited } = company();
    const goto = fake.page.goto.bind(fake.page);
    fake.page.goto = async (u) => {
      const result = await goto(u);
      if (u === COMPANY) fake.setUrl("https://careers.example.com/jobs/8072244");
      return result;
    };
    fake.state.html = '<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>';
    await drive(createGreenhouseFiller(fast).run(ctx), finish(fake));
    expect(visited).toEqual([COMPANY, EMBED]);
  });

  it("uses the board already known for the posting when the page shows none, without clicking", async () => {
    const { fake, ctx, visited } = company();
    fake.state.applyControl = true;
    await drive(createGreenhouseFiller(fast).run({ ...ctx, boardHint: { board: "acme", eu: false } }), finish(fake));
    expect(visited).toEqual([COMPANY, EMBED]);
    expect(fake.actions.filter((a) => a.selector === '[data-applyos-apply="1"]')).toHaveLength(0);
  });

  it("fails with a clear message when there is no Greenhouse form to find", async () => {
    const { fake, ctx, visited } = company();
    await expect(drive(createGreenhouseFiller({ ...fast, embedWaitMs: 10 }).run(ctx))).rejects.toThrow("Couldn't find the Greenhouse form on this company page");
    expect(visited).toEqual([COMPANY]);
    expect(fake.actions).toEqual([]);
  });
});

describe("acknowledgments", () => {
  const specs = (): FakeFieldSpec[] => [
    { selector: "#first_name", label: "First Name *", kind: "text", required: true },
    { selector: "#privacy", label: "Please review and acknowledge the Job Applicant Privacy Notice*", kind: "checkbox", required: true },
    { selector: "#arbitration", label: "Applicant Arbitration Agreement Acknowledgement*", kind: "combobox", required: true, menu: ["I acknowledge"] },
    { selector: "#alerts", label: "Send me job alerts", kind: "checkbox", required: false },
  ];

  it("ticks and picks only what the user switched on, and never marketing", async () => {
    const { fake, ctx, events } = setup(specs(), { answers: { ...answers, autoAcknowledge: true, autoAcceptArbitration: true } });
    const reported: string[] = [];
    await drive(createGreenhouseFiller(fast).run({ ...ctx, report: (e) => void (e.outcome === "AUTO_ACK" && reported.push(e.value ?? "")) }), () => {
      throw new Error("stop");
    }).catch(() => undefined);
    expect(fake.actions.filter((a) => a.type === "check").map((a) => a.selector)).toEqual(["#privacy"]);
    expect(reported).toEqual(["Acknowledged automatically: Privacy notice", "Acknowledged automatically: Arbitration agreement"]);
    expect(events.filter((e) => e.includes("greenhouse.auto_ack"))).toHaveLength(2);
  });

  it("leaves them to the human when off", async () => {
    const { fake, ctx } = setup(specs());
    await drive(createGreenhouseFiller(fast).run(ctx), () => {
      throw new Error("stop");
    }).catch(() => undefined);
    expect(fake.actions.filter((a) => a.type === "check")).toEqual([]);
  });
});

describe("greenhouse: saved ranked preferences", () => {
  it("picks distinct offices for the three location dropdowns", async () => {
    const offices = ["Chicago", "New York", "Seattle", "Remote in the US"];
    const labels = ["What is your first location preference?", "Second location preference", "Third location preference"];
    const specs = labels.map((label, i): FakeFieldSpec => ({ selector: `#l${i}`, label, kind: "combobox", required: true, menu: offices }));
    const { ctx, fake } = setup(specs, { answers: { ...answers, locationPreferences: ["Seattle", "NYC", "Remote"] } });
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    expect(fake.actions.filter((a) => a.type === "click" && OPT_CLICK.test(a.selector)).map((a) => a.detail)).toEqual(["Seattle", "New York", "Remote in the US"]);
    expect(fake.actions.filter((a) => a.type === "type")).toEqual([]);
  });
});

describe("swapping in a tailored resume during a handoff", () => {
  const tailored: FileUpload = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 a longer tailored one") };
  const untilFinalReview = async (gen: AsyncGenerator<StepResult>): Promise<Human> => {
    for (;;) {
      const next = await gen.next();
      if (next.done) throw new Error("no handoff");
      if (next.value.kind === "NEEDS_HUMAN") return next.value;
    }
  };

  it("replaces the file through setInputFiles and nothing else", async () => {
    const { fake, ctx } = setup();
    const gen = createGreenhouseFiller(fast).run(ctx);
    const handoff = await untilFinalReview(gen);
    const before = fake.actions.length;
    expect(await handoff.replaceResume?.(tailored)).toEqual({ status: "REPLACED", label: "Resume/CV" });
    expect(fake.actions.slice(before)).toEqual([{ type: "setInputFiles", selector: "#resume", detail: "resume.pdf" }]);
    expect(fake.files.get("#resume")?.buffer).toBe(tailored.buffer);
    await gen.return(undefined);
  });

  it("does nothing when Greenhouse has removed the input after the upload", async () => {
    const specs = fields().map((f) => (f.selector === "#resume" ? { ...f, fileGroup: '.file-upload[aria-labelledby="r"]' } : f));
    const { fake, ctx } = setup(specs);
    const gen = createGreenhouseFiller(fast).run(ctx);
    const handoff = await untilFinalReview(gen);
    const before = fake.actions.length;
    expect(await handoff.replaceResume?.(tailored)).toEqual({ status: "UNAVAILABLE", label: "Resume/CV" });
    expect(fake.actions.length).toBe(before);
    await gen.return(undefined);
  });

  const attached = (removeButtons: number) => fields().map((f) => (f.selector === "#resume" ? { ...f, fileGroup: RESUME_FILE_GROUP, removeButtons } : f));

  it("removes the uploaded file and uploads the approved one when the input is gone", async () => {
    const { fake, ctx } = setup(attached(1));
    const gen = createGreenhouseFiller(fast).run(ctx);
    const handoff = await untilFinalReview(gen);
    const before = fake.actions.length;
    expect(await handoff.replaceResume?.(tailored)).toEqual({ status: "REPLACED", label: "Resume/CV" });
    expect(fake.actions.slice(before)).toEqual([
      { type: "click", selector: RESUME_REMOVE_SELECTOR },
      { type: "setInputFiles", selector: "#resume", detail: "resume.pdf" },
    ]);
    expect(fake.files.get("#resume")?.buffer).toBe(tailored.buffer);
    await gen.return(undefined);
  });

  it("refuses when there are two remove buttons", async () => {
    const { fake, ctx } = setup(attached(2));
    const gen = createGreenhouseFiller(fast).run(ctx);
    const handoff = await untilFinalReview(gen);
    const before = fake.actions.length;
    expect(await handoff.replaceResume?.(tailored)).toEqual({ status: "UNAVAILABLE", label: "Resume/CV" });
    expect(fake.actions.length).toBe(before);
    expect(fake.files.get("#resume")?.buffer).toBe(resume.buffer);
    await gen.return(undefined);
  });

  it("normal filling never removes a file", async () => {
    const remove = vi.spyOn(ResumeSwapActor.prototype, "removeUploadedResume");
    const { fake, ctx } = setup(attached(1));
    const gen = createGreenhouseFiller(fast).run(ctx);
    await untilFinalReview(gen);
    expect(remove).not.toHaveBeenCalled();
    expect(fake.actions.filter((a) => a.selector === RESUME_REMOVE_SELECTOR)).toEqual([]);
    await gen.return(undefined);
    remove.mockRestore();
  });

  it("before the form is filled, the run uploads the new file later", async () => {
    const { fake, ctx } = setup();
    fake.state.recaptchaFrame = true;
    fake.state.challengeVisible = true;
    const gen = createGreenhouseFiller(fast).run(ctx);
    const captcha = await untilFinalReview(gen);
    expect(captcha.reason).toBe("CAPTCHA");
    expect(await captcha.replaceResume?.(tailored)).toEqual({ status: "DEFERRED" });
    expect(fake.actions.some((a) => a.type === "setInputFiles")).toBe(false);
    fake.state.recaptchaFrame = false;
    fake.state.challengeVisible = false;
    await untilFinalReview(gen);
    expect(fake.files.get("#resume")?.buffer).toBe(tailored.buffer);
    await gen.return(undefined);
  });
});

describe("job description before the resume upload", () => {
  it("waits for onDescription, so a resume swapped in there is the one uploaded", async () => {
    const { fake, ctx } = setup();
    let seen = false;
    ctx.ai = { context: { candidate: {} }, facts: {}, ask: async () => ({ ok: false, code: "CAP", provider: null }), usage: () => ({ calls: 0, byProvider: {} }) } as never;
    ctx.onDescription = async () => {
      seen = true;
      await new Promise((r) => setTimeout(r, 20));
      ctx.profile.resume = { ...resume, name: "tailored.pdf" };
    };
    const evaluate = fake.page.evaluate.bind(fake.page);
    ctx.page.evaluate = (async (fn: unknown, arg: unknown) =>
      (fn as { name?: string }).name === "extractJobDescription" ? "A real job description. ".repeat(20) : evaluate(fn as never, arg as never)) as never;
    await drive(createGreenhouseFiller(fast).run(ctx), finishAt(fake));
    expect(seen).toBe(true);
    expect(fake.files.get("#resume")?.name).toBe("tailored.pdf");
  });
});

describe("How did you hear about this opportunity?*", () => {
  it("falls back to Other when neither the saved source nor a synonym is offered", async () => {
    const answer = mapField({ key: "k", label: "How did you hear about this opportunity?*", kind: "combobox", required: true }, { fullName: "A B", email: "a@example.com", referralSource: "LinkedIn" });
    if (answer.kind !== "VALUE" || typeof answer.value !== "string") throw new Error("no answer");
    const fake = createFakeGreenhousePage([{ selector: "#heard", label: "How did you hear about this opportunity?*", kind: "combobox", required: true, menu: ["Friend", "Conference", "Other"] }]);
    const actor = new GuardedActor(fake.page, { fieldTimeoutMs: 3000, optionWaitMs: 1500, sleep: async () => undefined });
    await actor.pickComboboxOption("#heard", answer.value, [], { alt: answer.alt, match: answer.match });
    expect(fake.actions.filter((a) => a.type === "click").map((a) => a.detail)).toEqual(["Other"]);
  });
});

describe("a long legal preamble before the question", () => {
  const PREAMBLE =
    "Selecting 'Yes' to the question will result in your application being automatically screened out for this role. You may opt out of this automated processing or request information about how it was used with respect to you, including the logic, inputs, and outcome of the automated decision, by contacting privacy@pathward.com or (833) 898-0023. Pathward will not retaliate against you for exercising these rights. See our Applicant Privacy Notice for details. ";
  const LABEL = `${PREAMBLE}Will you now or in the future require Pathward to sponsor you for an employment-based visa (e.g., H-1B, L-1, TN) or to participate as an employer in an employment-based work authorization program (e.g., STEM OPT)?*`;

  it("is read whole, answered by rule, and cut short in logs and the report", async () => {
    expect(LABEL.length).toBeGreaterThan(600);
    const { fake, ctx, events } = setup([{ selector: "#question_9", label: LABEL, kind: "combobox", required: true, menu: ["Yes", "No"] }]);
    const reported: string[] = [];
    await drive(createGreenhouseFiller(fast).run({ ...ctx, report: (e) => void reported.push(`${e.label}|${e.value}|${e.outcome}`) }), (h) => {
      if (h.reason === "FINAL_REVIEW") fake.setUrl("/confirmation");
    });
    expect(fake.actions).toContainEqual({ type: "click", selector: expect.stringMatching(OPT_CLICK), detail: "No" });
    expect(reported).toHaveLength(1);
    expect(reported[0]).toContain("|FILLED");
    expect(reported[0]!.split("|")[0]!.length).toBeLessThanOrEqual(200);
    expect(events.join("\n")).not.toContain("retaliate");
  });
});

describe("demographic-data consent", () => {
  const label = "By checking this box, I consent to MongoDB collecting, storing, and processing my responses to the demographic data surveys above.*";
  const consent = (eeoSection: boolean): FakeFieldSpec => ({ selector: "#consent", label, kind: "checkbox", required: true, eeoSection });

  it.each([false, true])("ticks the box with the permission on, leaving the survey alone (in the EEO section: %s)", async (eeoSection) => {
    const { fake, ctx } = setup([...fields(), consent(eeoSection)], { answers: { ...answers, autoDemographicConsent: true } });
    const report: FillReportEntry[] = [];
    await drive(createGreenhouseFiller(fast).run({ ...ctx, report: (e) => void report.push(e) }), () => fake.setUrl("/confirmation"));
    expect(fake.actions.some((a) => a.selector === "#consent")).toBe(true);
    expect(fake.actions.some((a) => a.selector === "#question_4")).toBe(false);
    expect(report.find((e) => e.label === label)).toMatchObject({ outcome: "AUTO_ACK" });
  });

  it("leaves it to the user with the permission off", async () => {
    const { fake, ctx } = setup([...fields(), consent(false)], { answers: { ...answers, autoAcknowledge: true } });
    const report: FillReportEntry[] = [];
    await drive(createGreenhouseFiller(fast).run({ ...ctx, report: (e) => void report.push(e) }), () => fake.setUrl("/confirmation"));
    expect(fake.actions.some((a) => a.selector === "#consent")).toBe(false);
    expect(report.find((e) => e.label === label)).toMatchObject({ outcome: "NEEDS_YOU" });
  });
});
