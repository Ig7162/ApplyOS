import { withFieldHelp } from "./field-help";
import { disabilitySignatureValue, maySignDisability } from "@/domain/disability-signature";
import { chooseSelectOption } from "@/domain/select-choice";
import { revealer } from "./reveal";
import { followUpState, gatedResult, notApplicableText, otherSourceText, replayed, type ChildState } from "./follow-up-step";
import { FormNotFoundError, HandoffCapError } from "./form-not-found";
import { isBesideSignature, isDemographicConsentLabel, type AckCategory } from "@/domain/acknowledgments";
import { chooseCombinedRace, mapEeoOptions, type EeoAnswers } from "@/domain/eeo-mapping";
import { classifySetupQuestion } from "@/domain/setup-questions";
import { isSpokenLanguageLabel, mapAcknowledgment, mapField, mapGraduationConfirmation, mapRankedCheckboxes, isDeadlineQuestion, isShortFactLabel, matchLanguageOptions, matchOption, pronounCandidates, ruleChoice, type FieldKind, type MappingResult } from "@/domain/form-field-mapping";
import type { Place } from "@/domain/location-suggestions";
import { UNKNOWN_ABOUT_YOU, reportEntry, ruleSource, unfilledOutcome, type FillOutcome, type FillSource } from "@/domain/fill-report";
import { exactOptionIndex, findLearned, type LearnedAnswer, type LearnedHit } from "@/domain/learned-answers";
import { aiReviewDetail, optionalForAi, runAiStep, type AiCandidate } from "./ai-step";
import { intentLabels } from "../ai/intent";
import { runEquivalenceStep, type EquivalenceItem } from "./equivalence-step";
import { fixField, withFieldFix } from "./field-fix";
import { focusField } from "./field-focus";
import { pageReport, readPageAnswers, receiptFrom } from "./page-value";
import { isCoverLetterField } from "@/domain/cover-letter";
import { withCoverLetter, type CoverSlot } from "./cover-letter";
import { ActionError, offeredOptions } from "./greenhouse/actions";
import { boundedWait } from "./greenhouse/settle";
import { challengeShowing, installNameShim, loginWall } from "./greenhouse-filler";
import { LEVER_DESCRIPTION, visitForDescription } from "./job-description";
import { LeverActor } from "./lever/actions";
import { enumerateLeverFields, leverFieldsSchema, LEVER_FORM_SELECTOR, type LeverField } from "./lever/enumerate";
import { gotoWithRetry } from "./navigation";
import { withValues } from "./recheck";
import { proofLabel, proveBeforeReady, valuedRead, type Answer, type ProofSource } from "./proof";
import { finalCheck, type Redo } from "./self-check";
import { withResumeSwap, type ResumeSlot } from "./resume-swap";
import type { AutomationLog, FillerContext, FormFiller, PageLike, StepResult } from "./types";
import { bindReadSignal, steadyRead } from "./steady-read";

/**
 * Lever hosted postings (jobs.lever.co, jobs.eu.lever.co). Same hard rules as Greenhouse (CLAUDE.md "Form filling"):
 * never submits, hands CAPTCHAs / logins / unknown required fields to a human, always ends at FINAL_REVIEW. The only
 * page actions are in LeverActor.
 */

const HOSTS = new Set(["jobs.lever.co", "jobs.eu.lever.co"]);

export function isLeverUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && HOSTS.has(u.hostname.toLowerCase());
}

/** `<posting>` -> `<posting>/apply` (query kept). */
export function leverApplyUrl(url: string): string {
  const u = new URL(url);
  const path = u.pathname.replace(/\/+$/, "");
  u.pathname = path.endsWith("/apply") ? path : `${path}/apply`;
  u.hash = "";
  return u.toString();
}

/** `<posting>/apply` -> `<posting>`: the page that carries the job description. */
export function leverPostingUrl(url: string): string {
  const u = new URL(url);
  u.pathname = u.pathname.replace(/\/+$/, "").replace(/\/apply$/, "");
  u.hash = "";
  return u.toString();
}

export interface LeverOptions {
  formWaitMs?: number;
  pollMs?: number;
  fieldTimeoutMs?: number;
  /** Grace for a timed-out field action to finish before the actor stops acting. */
  stuckGraceMs?: number;
  optionWaitMs?: number;
  settleLoadMs?: number;
  settleIdleMs?: number;
  settlePauseMs?: number;
  /** Pause after the resume upload, so Lever's "auto-read" prefill lands before we write our own values (default 4s). */
  parsePauseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  maxHandoffs?: number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const HIDDEN_LOCATION = 'input[name="selectedLocation"]';

export async function readLeverFields(page: PageLike, tag: boolean): Promise<LeverField[]> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    const parsed = leverFieldsSchema.safeParse(await page.evaluate(enumerateLeverFields, { tag }));
    if (!parsed.success) throw new Error("Lever form enumeration returned an unexpected shape");
    return withFieldHelp(page, parsed.data);
  });
}

/** Read-only: Lever's "thanks" page. Page text only counts once the application form is gone. */
export async function leverConfirmationShown(page: PageLike): Promise<boolean> {
  return steadyRead(page, async () => {
    if (URL.canParse(page.url()) && /\/thanks\/?$/.test(new URL(page.url()).pathname)) return true;
    if ((await page.locator(LEVER_FORM_SELECTOR).count()) > 0) return false;
    const html = (await page.content()).toLowerCase();
    return ["application submitted!", "thanks for applying", "thank you for applying", "your application has been submitted"].some((t) => html.includes(t));
  });
}

type Plan =
  | { kind: "TEXT"; value: string; ack?: AckCategory[]; flag?: "check" }
  | { kind: "SELECT"; value: string; ack?: AckCategory[]; flag?: "check" }
  | { kind: "CHECK"; selectors: string[]; ack?: AckCategory[]; flag?: "check" }
  | { kind: "LOCATION"; place: Place }
  | { kind: "HUMAN" }
  | { kind: "SKIP" };

export const FIXED_LABELS: Readonly<Record<string, string>> = {
  name: "Full name",
  email: "Email",
  phone: "Phone",
  org: "Current company",
  "urls[LinkedIn]": "LinkedIn URL",
  "urls[GitHub]": "GitHub URL",
  "urls[Portfolio]": "Portfolio URL",
  "eeo[gender]": "Gender",
  "eeo[race]": "Race",
  "eeo[veteran]": "Veteran status",
  "eeo[disability]": "Disability status",
};

/** Fields the resume "auto-read" may prefill: our saved value replaces whatever is there. */
const OVERWRITE = /^(name|email|phone|org|location|urls\[.*\])$/;

export const isEeoName = (name: string): boolean => /^(eeo|surveysResponses)\[/.test(name);

function planEeoField(f: LeverField, eeo: EeoAnswers | null): Plan {
  const leave: Plan = f.required ? { kind: "HUMAN" } : { kind: "SKIP" };
  const label = FIXED_LABELS[f.name];
  // Only the four standard selects; signatures, dates and survey questions are never filled.
  if (!eeo || !label || f.kind !== "select") return leave;
  const options = f.options ?? [];
  const value = (f.name === "eeo[race]" ? chooseCombinedRace(eeo, options) : null) ?? mapEeoOptions(label, eeo, options)?.[0];
  return value === undefined ? leave : { kind: "SELECT", value };
}

/** The plan for an agreement or signature field; null when it is neither. */
function planAcknowledgment(f: LeverField, answers: FillerContext["profile"]["answers"], besideSignature: boolean): Plan | null {
  if (f.kind === "file" || f.kind === "unknown") return null;
  const result = mapAcknowledgment({ label: f.label, kind: f.kind, required: f.required, besideSignature, help: f.help, ...(f.options ? { options: f.options } : {}) }, answers);
  if (!result) return null;
  const leave: Plan = f.required ? { kind: "HUMAN" } : { kind: "SKIP" };
  if (result.kind !== "VALUE") return leave;
  const ack = result.ack;
  if (result.value === true) return { kind: "CHECK", selectors: [f.selector], ack };
  const value = Array.isArray(result.value) ? result.value[0] : result.value;
  if (typeof value !== "string") return leave;
  if (f.kind === "select") return { kind: "SELECT", value, ack };
  if (f.kind === "radio" || f.kind === "checkboxes") {
    const selector = f.optionSelectors?.[(f.options ?? []).indexOf(value)];
    return selector ? { kind: "CHECK", selectors: [selector], ack } : leave;
  }
  return { kind: "TEXT", value, ack };
}

export function planLeverField(f: LeverField, profile: FillerContext["profile"], eeo: EeoAnswers | null, besideSignature = false): Plan {
  const { answers } = profile;
  const leave: Plan = f.required ? { kind: "HUMAN" } : { kind: "SKIP" };
  // The survey's data-consent box sits among the EEO fields but is an agreement, under its own permission.
  if (isEeoName(f.name) && !(answers.autoDemographicConsent && isDemographicConsentLabel(f.label))) return planEeoField(f, eeo);
  if (f.name === "location") return answers.city ? { kind: "LOCATION", place: { city: answers.city, region: answers.region } } : leave;
  const acknowledgment = planAcknowledgment(f, answers, besideSignature);
  if (acknowledgment) return acknowledgment;
  // No rule answers essays or clearance questions (the AI step may draft essays, never clearance).
  if ((f.kind === "textarea" && !isSpokenLanguageLabel(f.label) && !isDeadlineQuestion(f.label) && !isShortFactLabel(f.label)) || (/\bclearance\b/i.test(f.label) && !classifySetupQuestion(f.label))) return leave;
  if (f.kind === "checkbox" || f.kind === "checkboxes") {
    const graduation = mapGraduationConfirmation({ ...f, kind: f.kind }, answers.educationEnd);
    if (graduation?.kind === "VALUE") {
      if (graduation.value === true) return { kind: "CHECK", selectors: [f.selector] };
      const hit = Array.isArray(graduation.value) ? graduation.value[0] : undefined;
      const selector = hit === undefined ? undefined : f.optionSelectors?.[(f.options ?? []).indexOf(hit)];
      return selector ? { kind: "CHECK", selectors: [selector] } : leave;
    }
    if (graduation) return leave;
  }
  if (f.kind === "checkboxes" && isSpokenLanguageLabel(f.label)) {
    const hits = matchLanguageOptions(f.options ?? [], answers.languages ?? []);
    const selectors = hits.flatMap((o) => f.optionSelectors?.[(f.options ?? []).indexOf(o)] ?? []);
    return selectors.length > 0 && selectors.length === hits.length ? { kind: "CHECK", selectors } : leave;
  }
  const ranked = f.kind === "checkboxes" ? mapRankedCheckboxes(f, answers) : null;
  if (ranked) {
    const hits = ranked.kind === "VALUE" && Array.isArray(ranked.value) ? ranked.value : [];
    const selectors = hits.flatMap((o) => f.optionSelectors?.[(f.options ?? []).indexOf(o)] ?? []);
    return selectors.length > 0 && selectors.length === hits.length ? { kind: "CHECK", selectors } : leave;
  }
  if (f.kind === "checkboxes") {
    // Never guessed: only a saved answer (pronouns, languages) ticks a box.
    if (!/pronoun/i.test(f.label) || !answers.pronouns) return leave;
    const hit = matchOption(f.options ?? [], pronounCandidates(answers.pronouns));
    const selector = hit === null ? undefined : f.optionSelectors?.[(f.options ?? []).indexOf(hit)];
    return selector ? { kind: "CHECK", selectors: [selector] } : leave;
  }
  const kind: FieldKind = f.kind;
  const result = mapField(
    { key: f.selector, label: FIXED_LABELS[f.name] ?? f.label, kind, required: f.required, help: f.help, ...(f.options ? { options: f.options } : {}) },
    answers,
    eeo,
  );
  if (result.kind === "NEEDS_HUMAN") return { kind: "HUMAN" };
  if (result.kind !== "VALUE" || typeof result.value !== "string") return leave;
  const flag = result.flag ? { flag: result.flag } : {};
  if (f.kind === "select") return { kind: "SELECT", value: result.value, ...flag };
  if (f.kind === "radio") {
    const selector = f.optionSelectors?.[(f.options ?? []).indexOf(result.value)];
    return selector ? { kind: "CHECK", selectors: [selector], ...flag } : leave;
  }
  return { kind: "TEXT", value: result.value };
}

/** The user's past answer for a question the rules left open. */
function planFromPast(f: LeverField, answers: readonly LearnedAnswer[]): { plan: Plan; id: string } | null {
  if (isEeoName(f.name) || f.name === "location") return null;
  const hit = findLearned({ ...f, label: FIXED_LABELS[f.name] ?? f.label }, answers);
  return hit ? planFromHit(f, hit) : null;
}

/** The plan that writes a saved answer. */
function planFromHit(f: LeverField, hit: LearnedHit): { plan: Plan; id: string } | null {
  if (isEeoName(f.name)) return null;
  const values = Array.isArray(hit.value) ? hit.value : [hit.value];
  const first = values[0] ?? "";
  if (f.name === "location") {
    const [city = "", region] = first.split(",").map((part) => part.trim());
    return city ? { plan: { kind: "LOCATION", place: { city, ...(region ? { region } : {}) } }, id: hit.id } : null;
  }
  if (f.kind === "text" || f.kind === "textarea" || f.kind === "url" || f.kind === "email" || f.kind === "tel") return { plan: { kind: "TEXT", value: first }, id: hit.id };
  if (f.kind === "select") return { plan: { kind: "SELECT", value: first }, id: hit.id };
  const selectors = values.flatMap((v) => f.optionSelectors?.[(f.options ?? []).indexOf(v)] ?? []);
  return selectors.length === values.length ? { plan: { kind: "CHECK", selectors }, id: hit.id } : null;
}

const labelForLog = (label: string): string => label.replace(/\s+/g, " ").trim().slice(0, 90);

interface Outcome {
  outcome: string;
  optionsSeen?: number;
  optionsSample?: string[];
}

export function createLeverFiller(opts: LeverOptions = {}): FormFiller {
  const formWaitMs = opts.formWaitMs ?? 15_000;
  const pollMs = opts.pollMs ?? 500;
  const sleep = opts.sleep ?? realSleep;
  const maxHandoffs = opts.maxHandoffs ?? 5;
  const fieldTimeoutMs = opts.fieldTimeoutMs ?? 8_000;
  const optionWaitMs = opts.optionWaitMs ?? 6_000;
  const settleLoadMs = opts.settleLoadMs ?? 8_000;
  const settleIdleMs = opts.settleIdleMs ?? 6_000;
  const settlePauseMs = opts.settlePauseMs ?? 1_000;
  const parsePauseMs = opts.parsePauseMs ?? 4_000;

  return {
    matches: isLeverUrl,
    recheck: async (page) =>
      withValues(page, (await readLeverFields(page, false)).map((f) => ({
        ...f, label: FIXED_LABELS[f.name] ?? f.label, eeoSection: isEeoName(f.name),
      }))),

    run: (ctx) => {
      const actor = new LeverActor(ctx.page, { fieldTimeoutMs, optionWaitMs, sleep, stuckGraceMs: opts.stuckGraceMs });
      const read = async () =>
        withValues(ctx.page, (await readLeverFields(ctx.page, false)).map((f) => ({ ...f, label: FIXED_LABELS[f.name] ?? f.label, eeoSection: isEeoName(f.name) })));
      /** LeverActor only: fill, selectOption, check. The location box (typed, then a suggestion) stays the user's. */
      const write = (f: LeverField) => async (values: string[]) => {
        const at = (v: string) => exactOptionIndex(f.options ?? [], v) ?? -1;
        const [first = ""] = values;
        if (f.name === "location" || (values.length !== 1 && f.kind !== "checkboxes")) throw new ActionError("REFUSED");
        if (f.kind === "text" || f.kind === "textarea" || f.kind === "url" || f.kind === "email" || f.kind === "tel") return actor.fillText(f.selector, first);
        if (f.kind === "select") {
          // Read again now: a list may have loaded since the fields were enumerated.
          const texts = (await actor.selectOptions(f.selector)) ?? f.options ?? [];
          const option = texts[exactOptionIndex(texts, first) ?? -1];
          if (option === undefined) throw new ActionError("NO_OPTION");
          return actor.selectOption(f.selector, option);
        }
        // Only a consent the user tapped gets here with one box (field-fix.ts).
        if (f.kind === "checkbox") return actor.check(f.selector);
        if (f.kind !== "radio" && f.kind !== "checkboxes") throw new ActionError("REFUSED");
        const boxes = values.map((v) => f.optionSelectors?.[at(v)]);
        if (!boxes.every((s): s is string => s !== undefined)) throw new ActionError("NO_OPTION");
        for (const box of boxes) await actor.check(box);
      };
      const targets = async () =>
        (await readLeverFields(ctx.page, false)).map((f) => ({ label: FIXED_LABELS[f.name] ?? f.label, kind: f.kind, eeo: isEeoName(f.name), selector: f.selector, optionSelectors: f.optionSelectors, write: write(f) }));
      return withFieldFix(withCoverLetter(ctx, sleep, (cover) => withResumeSwap(ctx, sleep, (slot) => steps(ctx, slot, cover))), (request) =>
        fixField(request, {
          sleep,
          read,
          targets,
        }),
        (label) => focusField(label, { page: ctx.page, targets }),
      );
    },
  };

  async function* steps({ page, jobUrl, signal, profile, eeo, log: logIn, ai, report, onDescription, learned, prepared, corrected, snapshot: keepStructure, eyes, timeZone, userEdits }: FillerContext, slot: ResumeSlot, cover: CoverSlot): AsyncGenerator<StepResult> {
    bindReadSignal(page, signal);
      const log: AutomationLog = logIn ?? (() => undefined);
      const actor = new LeverActor(page, { fieldTimeoutMs, optionWaitMs, sleep, stuckGraceMs: opts.stuckGraceMs, onStuck: () => log("lever.actor_stuck") });

      async function* clearBlockers(): AsyncGenerator<StepResult> {
        for (let i = 0; i < maxHandoffs; i++) {
          signal.throwIfAborted();
          if (await challengeShowing(page)) {
            yield { kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: async (p) => !(await challengeShowing(p)) };
            continue;
          }
          if (await loginWall(page)) {
            yield { kind: "NEEDS_HUMAN", reason: "LOGIN_REQUIRED", isResolved: async (p) => !(await loginWall(p)) };
            continue;
          }
          return;
        }
        throw new HandoffCapError("Lever page still blocked after repeated human handoffs");
      }

      signal.throwIfAborted();
      // Only for the AI step: the description lives on the posting page, before /apply.
      const posting = ai
        ? await visitForDescription(page, leverPostingUrl(jobUrl), { selectors: LEVER_DESCRIPTION, bodyFallback: true }, { ats: "lever", signal, log, sleep, settleLoadMs, settleIdleMs })
        : null;
      if (posting) await onDescription?.(posting);
      await gotoWithRetry(page, leverApplyUrl(jobUrl), { sleep, signal, log });
      await page.waitForLoadState("domcontentloaded");
      yield* clearBlockers();

      const polls = Math.max(1, Math.ceil(formWaitMs / pollMs));
      for (let i = 0; (await steadyRead(page, () => page.locator(LEVER_FORM_SELECTOR).count())) === 0; i++) {
        signal.throwIfAborted();
        if (i >= polls) throw new FormNotFoundError("Lever application form not found on the page");
        await sleep(pollMs);
      }
      const loaded = await boundedWait(() => page.waitForLoadState("load"), settleLoadMs);
      const idle = await boundedWait(() => page.waitForLoadState("networkidle"), settleIdleMs);
      signal.throwIfAborted();
      await sleep(settlePauseMs);
      log("lever.settle", { settled: loaded && idle });
      yield* clearBlockers();

      let fields = await readLeverFields(page, true);
      log("lever.fields_found", { count: fields.length });
      if (fields.length === 0) throw new FormNotFoundError("Lever form has no recognizable fields");
      yield { kind: "CONTINUE" };

      const needHuman = new Set<string>();
      const outcomes = new Map<string, Outcome>();
      const degrade = (f: LeverField, e: ActionError, flag: boolean) => {
        log("lever.field_degraded", { code: e.code, kind: f.kind, required: f.required });
        outcomes.set(f.selector, {
          outcome: `DEGRADED:${e.code}`,
          // Never option texts for demographic questions.
          ...(!isEeoName(f.name) && e.optionsSeen !== undefined ? { optionsSeen: e.optionsSeen, optionsSample: e.optionsSample } : {}),
        });
        if (flag) needHuman.add(f.selector);
      };

      // ---- resume FIRST: Lever reads it and prefills name/email/..., which the fill stage then overwrites ----
      const isResume = (f: LeverField) => f.kind === "file" && (f.name === "resume" || /\b(resume|cv)\b/i.test(f.label));
      let uploaded = false;
      for (const f of fields.filter(isResume)) {
        signal.throwIfAborted();
        slot.use({
          label: f.label,
          inputSelector: f.selector,
          present: async () => (await readLeverFields(page, false)).some((r) => r.selector === f.selector && isResume(r)),
          upload: (file) => actor.uploadResume(f.selector, file),
        });
        if (!profile.resume) {
          outcomes.set(f.selector, { outcome: "RESUME_MISSING" });
          if (f.required) needHuman.add(f.selector);
          continue;
        }
        try {
          await actor.uploadResume(f.selector, profile.resume);
          let stuck = false;
          for (let i = 0; i < 10 && !stuck; i++) {
            signal.throwIfAborted();
            stuck = (await readLeverFields(page, false)).some((r) => r.selector === f.selector && r.filled);
            if (!stuck) await sleep(500);
          }
          if (!stuck) throw new ActionError("NOT_STUCK");
          outcomes.set(f.selector, { outcome: "RESUME_UPLOADED" });
          uploaded = true;
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          degrade(f, e, f.required);
        }
      }
      slot.done();
      if (uploaded) {
        await sleep(parsePauseMs);
        fields = await readLeverFields(page, true);
      }
      yield { kind: "CONTINUE" };

      // ---- fill ----
      async function apply(f: LeverField, plan: Plan): Promise<void> {
        switch (plan.kind) {
          case "TEXT":
            await actor.fillText(f.selector, plan.value); // checked by the verify pass below
            return;
          case "SELECT": {
            const texts = (await actor.selectOptions(f.selector)) ?? f.options ?? [];
            const option = texts[chooseSelectOption(f.label, texts, plan.value) ?? -1];
            if (option === undefined) throw new ActionError("NO_OPTION", offeredOptions(texts));
            await actor.selectOption(f.selector, option);
            return;
          }
          case "CHECK":
            for (const s of plan.selectors) await actor.check(s);
            return;
          case "LOCATION":
            await actor.pickLocation(f.selector, plan.place, HIDDEN_LOCATION);
            return;
          default:
            throw new ActionError("REFUSED");
        }
      }

      /** Does the field still hold what we put there? Text values are compared (phones by digits), the rest by state. */
      async function holds(f: LeverField, plan: Plan, latest?: Map<string, LeverField>): Promise<boolean> {
        if (plan.kind !== "TEXT") return latest?.get(f.selector)?.filled === true;
        const got = (await actor.readValue(f.selector)).trim();
        const want = plan.value.trim();
        if (f.kind === "tel" || f.name === "phone") return got.replace(/\D/g, "").endsWith(want.replace(/\D/g, ""));
        return got.toLowerCase() === want.toLowerCase();
      }

      const filledNow: { field: LeverField; plan: Plan }[] = [];
      const fromPast = new Map<string, string>();
      const coverFields: LeverField[] = [];
      // Wordings no rule knows: the model may name which rule's question they ask (never the answer).
      const via = await intentLabels(
        ai,
        profile.answers,
        fields
          .filter((f) => !f.filled && !isEeoName(f.name) && f.name !== "location" && !FIXED_LABELS[f.name] && !corrected?.(f))
          .map((f) => ({ key: f.selector, label: f.label, kind: f.kind, required: f.required, options: f.options, help: f.help })),
        { signal, log },
      );
      const viaIntent = new Set<string>();
      /** Fields the user's correction speaks for: no other route may answer them. */
      const held = new Set<string>();
      /** Already filled when the run looked, with what the rules would have written. */
      const alreadyFilled: Array<{ field: LeverField; ruled: MappingResult }> = [];
      /** Follow-up questions: rules only, and only once the answer above meets their condition. */
      const children = new Map<string, ChildState>();
      const fallback = new Map<string, Plan>();
      /** What each field should hold, for the vision help (eyes/) if it will not go in. */
      const wanted = new Map<string, Plan>();
      await eyes?.before(fields.filter((f) => !f.filled && f.kind !== "file").map((f) => f.selector));
      const queue = [...fields];
      const reveal = revealer({
        fields,
        keyOf: (f) => f.selector,
        read: () => readLeverFields(page, true),
        written: () => filledNow.length,
        settle: () => sleep(pollMs),
        add: (fresh) => void queue.push(...fresh),
      });
      for (let next = 0; next < queue.length || (await reveal()); next++) {
        const f = queue[next]!;
        signal.throwIfAborted();
        if (isResume(f)) continue;
        if (f.filled && !OVERWRITE.test(f.name)) {
          outcomes.set(f.selector, { outcome: "ALREADY_FILLED" });
          if (!isEeoName(f.name) && f.kind !== "file") {
            const mine = planLeverField(f, profile, null, false);
            alreadyFilled.push({ field: f, ruled: mine.kind === "TEXT" || mine.kind === "SELECT" ? { kind: "VALUE", value: mine.value } : { kind: "SKIP" } });
          }
          continue;
        }
        if (cover.on && !f.filled && !isEeoName(f.name) && isCoverLetterField(f)) {
          coverFields.push(f);
          continue;
        }
        let plan: Plan = f.kind === "file" ? (f.required ? { kind: "HUMAN" } : { kind: "SKIP" }) : planLeverField(f, profile, eeo ?? null, isBesideSignature(fields.map((x) => x.label), fields.indexOf(f)));
        const child = await followUpState(page, fields, fields.indexOf(f));
        if (child) {
          children.set(f.selector, child);
          const value = plan.kind === "TEXT" || plan.kind === "SELECT" ? plan.value : "";
          const gated = gatedResult(child, f, plan.kind === "HUMAN" || plan.kind === "SKIP" ? { kind: "SKIP" } : { kind: "VALUE", value });
          const na = notApplicableText(child, f);
          const heard = otherSourceText(child, f, profile.answers.referralSource);
          if (heard) plan = { kind: "TEXT", value: heard };
          else if (na) plan = { kind: "TEXT", value: na, flag: "check" };
          else if (child.gate !== "MET") plan = f.required ? { kind: "HUMAN" } : { kind: "SKIP" };
          else if (gated.kind !== "VALUE" && plan.kind !== "HUMAN") plan = f.required ? { kind: "HUMAN" } : { kind: "SKIP" };
        }
        const canonical = child ? undefined : via.get(f.selector);
        if (plan.kind === "HUMAN" && canonical) {
          const again = planLeverField({ ...f, label: canonical }, profile, eeo ?? null, false);
          if (again.kind !== "HUMAN" && again.kind !== "SKIP") {
            plan = again;
            viaIntent.add(f.selector);
          }
        }
        const label = FIXED_LABELS[f.name] ?? f.label;
        const found = f.kind === "file" ? null : (corrected?.({ ...f, label, eeoSection: isEeoName(f.name) }) ?? null);
        if (found) held.add(f.selector);
        // A corrected answer still waits for a follow-up's condition.
        const fixed = found?.do === "answer" && child && child.gate !== "MET" ? null : found;
        if (fixed) {
          const mine = fixed.do === "answer" ? planFromHit(f, fixed.hit) : null;
          plan = mine?.plan ?? (f.required ? { kind: "HUMAN" } : { kind: "SKIP" });
          if (mine) fromPast.set(f.selector, mine.id);
        }
        // A parked form's own answer beats the rules.
        const hit = found || f.kind === "file" ? null : replayed(child, f.required, prepared?.({ ...f, label: FIXED_LABELS[f.name] ?? f.label }) ?? null, plan.kind !== "HUMAN" && plan.kind !== "SKIP");
        const saved = hit ? planFromHit(f, hit) : null;
        const ruled = saved && plan.kind !== "HUMAN" && plan.kind !== "SKIP" ? plan : null;
        if (ruled) fallback.set(f.selector, ruled);
        if (saved) {
          fromPast.set(f.selector, saved.id);
          plan = saved.plan;
        } else if (!found && !child && (plan.kind === "HUMAN" || plan.kind === "SKIP") && !f.filled) {
          const past = planFromPast(f, learned?.answers ?? []);
          if (past) {
            fromPast.set(f.selector, past.id);
            plan = past.plan;
          }
        }
        if (plan.kind === "HUMAN" || plan.kind === "SKIP") {
          outcomes.set(f.selector, { outcome: f.filled ? "ALREADY_FILLED" : plan.kind === "HUMAN" ? "NEEDS_HUMAN_MAPPER" : "SKIPPED" });
          if (plan.kind === "HUMAN" && !f.filled) needHuman.add(f.selector);
          if (f.filled && !isEeoName(f.name) && f.kind !== "file") alreadyFilled.push({ field: f, ruled: { kind: "SKIP" } });
          continue;
        }
        wanted.set(f.selector, plan);
        try {
          await apply(f, plan);
          outcomes.set(f.selector, { outcome: "FILLED" });
          filledNow.push({ field: f, plan });
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          fallback.delete(f.selector);
          if (ruled) {
            fromPast.delete(f.selector);
            try {
              await apply(f, ruled);
              outcomes.set(f.selector, { outcome: "FILLED" });
              filledNow.push({ field: f, plan: ruled });
              continue;
            } catch (again) {
              signal.throwIfAborted();
              if (!(again instanceof ActionError)) throw again;
            }
          }
          // A location that could not be chosen is always shown to the human: typed text alone is not an answer.
          degrade(f, e, f.required || plan.kind === "LOCATION");
        }
      }

      // ---- the saved answer is worded unlike every option ----
      const equivalents = fields.flatMap((f): EquivalenceItem[] => {
        const outcome = outcomes.get(f.selector)?.outcome;
        if ((outcome !== "NEEDS_HUMAN_MAPPER" && outcome !== "DEGRADED:NO_OPTION") || isEeoName(f.name) || f.name === "location" || children.has(f.selector) || held.has(f.selector)) return [];
        if (f.kind !== "select" && f.kind !== "radio") return [];
        const label = FIXED_LABELS[f.name] ?? via.get(f.selector) ?? f.label;
        if (/\bclearance\b/i.test(label)) return [];
        const choice = ruleChoice({ key: f.selector, label, kind: f.kind, required: f.required, ...(f.options ? { options: f.options } : {}) }, profile.answers);
        if (!choice) return [];
        return [
          {
            key: f.selector,
            choice,
            options: f.options,
            apply: async (option) => {
              const box = f.optionSelectors?.[(f.options ?? []).indexOf(option)];
              if (f.kind === "radio" && !box) throw new ActionError("NO_OPTION");
              const plan: Plan = f.kind === "select" ? { kind: "SELECT", value: option } : { kind: "CHECK", selectors: [box ?? ""] };
              await apply(f, plan);
              filledNow.push({ field: f, plan });
            },
          },
        ];
      });
      const matched = await runEquivalenceStep(ai, equivalents, { signal, log });
      for (const selector of matched.keys()) {
        outcomes.set(selector, { outcome: "FILLED" });
        needHuman.delete(selector);
      }

      // ---- verify once, refill once (late resume parsing or hydration can overwrite) ----
      const snapshot = async () => new Map((await readLeverFields(page, false)).map((r) => [r.selector, r]));
      let latest = await snapshot();
      let refills = 0;
      for (const { field, plan } of filledNow) {
        signal.throwIfAborted();
        try {
          if (await holds(field, plan, latest)) continue;
          refills += 1;
          // A replayed answer that did not stay gives way to the rule's own.
          const ruled = fallback.get(field.selector);
          if (ruled) fromPast.delete(field.selector);
          await apply(field, ruled ?? plan);
          latest = await snapshot();
          if (!(await holds(field, ruled ?? plan, latest))) throw new ActionError("NOT_STUCK");
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          degrade(field, e, field.required);
        }
      }
      log("lever.refill", { count: refills });

      // ---- cover letter: only an approved one (cover-letter.ts) ----
      for (const f of coverFields) {
        signal.throwIfAborted();
        const now = async () => (await snapshot()).get(f.selector);
        const outcome = await cover.handle({
          label: f.label,
          kind: f.kind === "file" ? "file" : "textarea",
          required: f.required,
          present: async () => (await now())?.kind === f.kind,
          write: (letter) => (f.kind === "file" ? actor.uploadResume(f.selector, letter.file) : actor.fillText(f.selector, letter.text)),
          filled: async () => (await now())?.filled === true,
          parked: f.kind === "textarea" ? [prepared?.(f)?.value].flat()[0]?.toString() : undefined,
        });
        outcomes.set(f.selector, { outcome });
        if (outcome === "COVER_MISSING" || outcome === "COVER_FAILED") needHuman.add(f.selector);
      }
      cover.done();
      latest = await snapshot();
      // What we answered may have made the disability signature boxes needed (or not): they are signed below or left.
      for (const f of fields.filter((x) => /^eeo\[disabilitySignature(Date)?\]$/.test(x.name))) {
        const now = latest.get(f.selector);
        if (!now || now.required === f.required || now.filled) continue;
        f.required = now.required;
        outcomes.set(f.selector, { outcome: now.required ? "NEEDS_HUMAN_MAPPER" : "SKIPPED" });
        if (now.required) needHuman.add(f.selector);
        else needHuman.delete(f.selector);
      }

      const aiRedo = new Map<string, Redo>();
      const aiUnknown = new Set<string>();
      // ---- AI step: what the rules could not answer (blocked categories are filtered inside runAiStep) ----
      let aiDetail: string | undefined;
      if (ai) {
        const candidates = fields.flatMap((f): AiCandidate[] => {
          const outcome = outcomes.get(f.selector)?.outcome;
          const required = needHuman.has(f.selector) && outcome === "NEEDS_HUMAN_MAPPER";
          if (children.has(f.selector) || held.has(f.selector) || isEeoName(f.name) || (!required && (f.filled || !optionalForAi(f, outcome)))) return [];
          if (f.kind !== "text" && f.kind !== "textarea" && f.kind !== "select" && f.kind !== "radio" && f.kind !== "checkboxes" && f.kind !== "checkbox") return [];
          const kind = f.kind;
          const selectorFor = (option: string): string => {
            const s = f.optionSelectors?.[(f.options ?? []).indexOf(option)];
            if (!s) throw new ActionError("NO_OPTION");
            return s;
          };
          return [
            {
              question: {
                id: f.selector,
                label: f.label,
                kind,
                required: f.required,
                multi: kind === "checkboxes",
                ...(f.options ? { options: f.options } : {}),
                ...(f.maxLength ? { maxLength: f.maxLength } : {}),
                ...(f.help ? { help: f.help } : {}),
              },
              apply: async (answer) => {
                const first = answer[0] ?? "";
                if (kind === "text" || kind === "textarea") return apply(f, { kind: "TEXT", value: first });
                if (kind === "select") return apply(f, { kind: "SELECT", value: first });
                return apply(f, { kind: "CHECK", selectors: answer.map(selectorFor) });
              },
            },
          ];
        });
        if (candidates.length > 0) {
          const result = await runAiStep(ai, candidates, {
            signal,
            log,
            posting,
            ...(report ? { report } : {}),
            filled: async (ids) => {
              latest = await snapshot();
              return new Set(ids.filter((id) => latest.get(id)?.filled === true));
            },
          });
          for (const id of result.unknown) aiUnknown.add(id);
          for (const id of result.answered) {
            needHuman.delete(id);
            outcomes.set(id, { outcome: "AI_ANSWERED" });
          }
          for (const [id, w] of result.written) aiRedo.set(id, w);
          aiDetail = aiReviewDetail(result.labels);
        }
      }

      // ---- self-check: everything written still holds its answer, or it is the user's ----
      const redo = new Map<string, Redo>(aiRedo);
      for (const { field, plan } of filledNow) {
        if (outcomes.get(field.selector)?.outcome !== "FILLED") continue;
        const expected = plan.kind === "TEXT" || plan.kind === "SELECT" ? [plan.value] : undefined;
        redo.set(field.selector, { expected, write: () => apply(field, plan) });
      }
      let written: Answer[] = [];
      const unstuck = await finalCheck(redo, {
        keep: (answers) => void (written = answers),
        page,
        signal,
        log,
        eyes,
        read: async () => (await readLeverFields(page, false)).map((r) => ({ ...r, label: FIXED_LABELS[r.name] ?? r.label, key: r.selector, eeoSection: isEeoName(r.name) })),
      });
      for (const selector of unstuck) {
        const field = fields.find((f) => f.selector === selector);
        if (field) degrade(field, new ActionError("NOT_STUCK"), field.required);
      }
      // ---- vision help for a required field that would not go in; the answer is still the rules' ----
      for (const [selector, plan] of wanted) {
        const field = fields.find((f) => f.selector === selector);
        if (!field || isEeoName(field.name) || !("value" in plan) || typeof plan.value !== "string") continue;
        if (!/^DEGRADED:(NO_OPTION|NOT_STUCK|TIMEOUT|APPLY_TIMEOUT)$/.test(outcomes.get(selector)?.outcome ?? "")) continue;
        if (!(await eyes?.rescue({ label: field.label, selector, kind: field.kind, required: field.required, values: [plan.value] }))) continue;
        outcomes.set(selector, { outcome: "FILLED" });
        filledNow.push({ field, plan });
        needHuman.delete(selector);
      }

      /** What the review screen says about one field. */
      function reviewOf(f: LeverField, outcome: string): [FillOutcome, FillSource, string | readonly string[] | undefined] {
        if (outcome === "ALREADY_FILLED") return ["FILLED", "page", undefined];
        if (outcome === "RESUME_UPLOADED") return ["FILLED", "profile", profile.resume?.name];
        if (outcome.startsWith("DEGRADED:")) return ["FAILED", "none", undefined];
        const plan = filledNow.find((done) => done.field.selector === f.selector)?.plan;
        if (outcome !== "FILLED" || !plan) return [unfilledOutcome(f.required), "none", undefined];
        const value =
          plan.kind === "TEXT" || plan.kind === "SELECT"
            ? plan.value
            : plan.kind === "LOCATION"
              ? [plan.place.city, plan.place.region].filter(Boolean).join(", ")
              : plan.kind === "CHECK"
                ? plan.selectors.map((s) => f.options?.[(f.optionSelectors ?? []).indexOf(s)] ?? "").filter(Boolean)
                : undefined;
        return ["FILLED", fromPast.has(f.selector) ? "past_answer" : ruleSource(f.label), value];
      }

      // ---- the disability form's own name and date (domain/disability-signature.ts) ----
      const signed = new Set<string>();
      if (maySignDisability(profile.answers, eeo)) {
        latest = await snapshot();
        let answered = false;
        for (const { field, plan } of filledNow) {
          if (field.name === "eeo[disability]" && outcomes.get(field.selector)?.outcome === "FILLED" && (await holds(field, plan, latest))) answered = true;
        }
        for (const f of answered ? fields : []) {
          const box = f.name === "eeo[disabilitySignature]" ? "name" : f.name === "eeo[disabilitySignatureDate]" ? "date" : null;
          if (!box || latest.get(f.selector)?.filled !== false) continue;
          const plan: Plan = { kind: "TEXT", value: disabilitySignatureValue(box, profile.answers, { now: new Date(), timeZone }) };
          try {
            await apply(f, plan);
            outcomes.set(f.selector, { outcome: "FILLED" });
            filledNow.push({ field: f, plan });
            signed.add(f.selector);
            needHuman.delete(f.selector);
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
            degrade(f, e, f.required);
          }
        }
        if (signed.size > 0) latest = await snapshot();
      }

      const onPage = await readPageAnswers(page, signal, alreadyFilled);
      const closest = new Map(equivalents.map((e) => [e.key, e.choice.values[0]]));

      const counts: Record<string, number> = {};
      for (const f of fields) {
        const o = outcomes.get(f.selector) ?? { outcome: "SKIPPED" };
        counts[o.outcome] = (counts[o.outcome] ?? 0) + 1;
        const done = filledNow.find((d) => d.field.selector === f.selector)?.plan;
        if (o.outcome === "FILLED" && done && (done.kind === "TEXT" || done.kind === "SELECT" || done.kind === "CHECK")) {
          for (const category of done.ack ?? []) log("lever.auto_ack", { category });
        }
        log("lever.field", {
          label: labelForLog(f.label),
          kind: f.kind,
          required: f.required,
          filled: latest.get(f.selector)?.filled ?? f.filled,
          outcome: o.outcome,
          ...(o.optionsSeen !== undefined ? { optionsSeen: o.optionsSeen } : {}),
          ...(o.optionsSample !== undefined ? { optionsSample: o.optionsSample } : {}),
        });
        // AI answers were reported by the AI step itself.
        if (report && o.outcome !== "AI_ANSWERED" && !o.outcome.startsWith("COVER_")) {
          const [outcome, source, value] = reviewOf(f, o.outcome);
          report(reportEntry({ ...(signed.has(f.selector) ? { signed: true } : {}), 
            label: FIXED_LABELS[f.name] ?? f.label, help: f.help, kind: f.kind, required: f.required, outcome, source: isEeoName(f.name) ? "eeo" : source, value,
            intent: o.outcome === "FILLED" && (viaIntent.has(f.selector) || (matched.has(f.selector) && via.has(f.selector))) && !fromPast.has(f.selector),
            matched: o.outcome === "FILLED" && matched.has(f.selector) ? "equivalence" : undefined,
            flag: o.outcome === "FILLED" && done && (done.kind === "TEXT" || done.kind === "SELECT" || done.kind === "CHECK") ? done.flag : undefined,
            note: o.outcome === "FILLED" ? undefined : (children.get(f.selector)?.note ?? (aiUnknown.has(f.selector) ? UNKNOWN_ABOUT_YOU : undefined)),
            ...(o.outcome === "ALREADY_FILLED" ? pageReport(onPage.get(f.selector)) : {}),
            ...(o.outcome === "FILLED" ? receiptFrom(viaIntent.has(f.selector) || matched.has(f.selector) ? via.get(f.selector) : undefined, matched.has(f.selector) ? closest.get(f.selector) : undefined) : {}),
          }));
        }
        if (!isEeoName(f.name)) await keepStructure?.({ selector: f.selector, label: f.label, kind: f.kind, outcome: o.outcome });
      }
      log("lever.summary", counts);
      for (const [selector, answerId] of fromPast) if (outcomes.get(selector)?.outcome === "FILLED") learned?.used(answerId);
      yield { kind: "CONTINUE" };

      if (needHuman.size > 0) {
        const selectors = [...needHuman];
        log("lever.needs_human_fields", { count: selectors.length });
        yield {
          kind: "NEEDS_HUMAN",
          reason: "UNKNOWN_FIELD",
          ...(aiDetail ? { detail: aiDetail } : {}),
          isResolved: async (p) => {
            const now = new Map((await readLeverFields(p, false)).map((r) => [r.selector, r]));
            return selectors.every((s) => now.get(s)?.filled === true);
          },
        };
      }

      // ---- final review: a human presses Submit (and solves hCaptcha). We only watch for the thanks page. ----
      // No cap here: each turn takes a tap of the user's, and the wait clocks bound it. A finished form is never failed.
      const source: ProofSource = {
        read: async (p) => valuedRead(p, (await readLeverFields(p, false)).map((f) => ({ ...f, label: FIXED_LABELS[f.name] ?? f.label, eeoSection: isEeoName(f.name) }))),
        answers: () => written,
      };
      const asked = new Set(fields.flatMap((f) => (needHuman.has(f.selector) ? [proofLabel(FIXED_LABELS[f.name] ?? f.label)] : [])));
      for (;;) {
        signal.throwIfAborted();
        if (await leverConfirmationShown(page)) {
          yield { kind: "SUBMITTED" };
          return;
        }
        const proof = yield* proveBeforeReady({ page, source, signal, log, sleep, edits: userEdits, report, asked });
        // The user was asked about a field and may have sent it themselves meanwhile: look again from the top.
        if (proof.askedUser) continue;
        yield {
          kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", proof, isResolved: leverConfirmationShown, ...(aiDetail ? { detail: aiDetail } : {}),
          submit: {
            ats: "lever",
            recheck: async (p) =>
              withValues(p, (await readLeverFields(p, false)).map((f) => ({ ...f, label: FIXED_LABELS[f.name] ?? f.label, eeoSection: isEeoName(f.name) }))),
          },
        };
      }
  }
}

export const leverFiller = createLeverFiller();
