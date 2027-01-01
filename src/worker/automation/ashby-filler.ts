import { startDay } from "@/domain/work-days";
import { plainWording } from "@/domain/plain-wordings";
import { mapCheckboxGroup } from "@/domain/checkbox-groups";
import { withFieldHelp } from "./field-help";
import { shapeError } from "./shape-error";
import { disabilitySignatureValue, isDisabilityQuestion, maySignDisability } from "@/domain/disability-signature";
import { revealer } from "./reveal";
import { followUpState, gatedResult, notApplicableText, otherSourceText, replayed, type ChildState } from "./follow-up-step";
import { findDisabilityBoxes } from "./disability-form";
import { FormNotFoundError, HandoffCapError } from "./form-not-found";
import {
  degreeLevelOption,
  isEeoLabel,
  isReferralSourceLabel,
  isGraduationDateLabel,
  isStartDateLabel,
  mapAcknowledgment,
  mapField,
  ruleChoice,
  mapGraduationConfirmation, isDeadlineQuestion,
  normalizeLabel,
  visaTypeNoneOption,
  type FieldDescriptor,
  type MappingResult,
} from "@/domain/form-field-mapping";
import { formatSignatureDate, isBesideSignature, isSignatureDateLabel, type AckCategory } from "@/domain/acknowledgments";
import { mapCombinedRaceOption, type EeoAnswers } from "@/domain/eeo-mapping";
import type { CandidateAnswers } from "@/domain/candidate-answers";
import { UNKNOWN_ABOUT_YOU, reportEntry, ruleSource, unfilledOutcome, type FillOutcome, type FillSource } from "@/domain/fill-report";
import { exactOptionIndex, findLearned, type LearnedAnswer, type LearnedHit } from "@/domain/learned-answers";
import { aiReviewDetail, optionalForAi, runAiStep, type AiCandidate } from "./ai-step";
import { intentLabels } from "../ai/intent";
import { runEquivalenceStep, type EquivalenceItem } from "./equivalence-step";
import { AshbyActor } from "./ashby/actions";
import { isCoverLetterField } from "@/domain/cover-letter";
import { withCoverLetter, type CoverSlot } from "./cover-letter";
import { ashbyConfirmation, ashbyFieldsSchema, enumerateAshbyFields, FIELD_ENTRY_SELECTOR, type AshbyField } from "./ashby/enumerate";
import { fixField, withFieldFix } from "./field-fix";
import { focusField } from "./field-focus";
import { pageReport, readPageAnswers, receiptFrom } from "./page-value";
import { ActionError } from "./greenhouse/actions";
import { boundedWait } from "./greenhouse/settle";
import { ASHBY_DESCRIPTION, visitForDescription } from "./job-description";
import { challengeShowing, installNameShim, loginWall } from "./greenhouse-filler";
import { gotoWithRetry } from "./navigation";
import { withValues } from "./recheck";
import { proofLabel, proveBeforeReady, valuedRead, type Answer, type ProofSource } from "./proof";
import { finalCheck, type Redo } from "./self-check";
import { withResumeSwap, type ResumeSlot } from "./resume-swap";
import type { AutomationLog, FillerContext, FormFiller, PageLike, StepResult } from "./types";
import { bindReadSignal, steadyRead } from "./steady-read";

/**
 * Ashby hosted job boards (jobs.ashbyhq.com) only.
 *
 * HARD RULES (see CLAUDE.md "Form filling"): this adapter never submits. It fills what the profile can answer, hands
 * unknown required fields and the CAPTCHA to a human, and always ends at a FINAL_REVIEW handoff. The only page actions
 * are in AshbyActor.
 */

export function isAshbyUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && u.hostname.toLowerCase() === "jobs.ashbyhq.com";
}

/** The form lives at `<job url>/application`; the query string is kept. */
export function ashbyApplicationUrl(jobUrl: string): string {
  const u = new URL(jobUrl);
  const path = u.pathname.replace(/\/+$/, "");
  u.pathname = path.endsWith("/application") ? path : `${path}/application`;
  return u.toString();
}

/** `<job url>/application` -> `<job url>`: the Overview tab, which carries the job description. */
export function ashbyPostingUrl(jobUrl: string): string {
  const u = new URL(jobUrl);
  u.pathname = u.pathname.replace(/\/+$/, "").replace(/\/application$/, "");
  return u.toString();
}

export interface AshbyOptions {
  /** How long to wait for the form to appear (default 15s). */
  formWaitMs?: number;
  pollMs?: number;
  fieldTimeoutMs?: number;
  /** Grace for a timed-out field action to finish before the actor stops acting. */
  stuckGraceMs?: number;
  optionWaitMs?: number;
  settleLoadMs?: number;
  settleIdleMs?: number;
  settlePauseMs?: number;
  /** Most the posting-page visit (for the job description) may take. */
  postingCapMs?: number;
  sleep?: (ms: number) => Promise<void>;
  maxHandoffs?: number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function readAshbyFields(page: PageLike, tag: boolean): Promise<AshbyField[]> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    const parsed = ashbyFieldsSchema.safeParse(await page.evaluate(enumerateAshbyFields, { tag }));
    if (!parsed.success) throw shapeError("Ashby form enumeration", parsed.error);
    return withFieldHelp(page, parsed.data);
  });
}

/** Read-only: Ashby's success state is on screen. */
export async function ashbyConfirmationShown(page: PageLike): Promise<boolean> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    return (await page.evaluate(ashbyConfirmation, undefined)) === true;
  });
}

type Plan =
  | { do: "text"; value: string; ack?: AckCategory[]; flag?: "check" }
  | { do: "location"; value: string }
  | { do: "school"; value: string; alt: string[] }
  | { do: "option"; value: string; alt: string[]; match: "exact" | "contains" }
  | { do: "select"; option: string; flag?: "check" }
  | { do: "yesno"; yes: boolean; ack?: AckCategory[] }
  | { do: "check"; indexes: number[]; ack?: AckCategory[]; flag?: "check" }
  | { do: "resume" }
  | { do: "skip" }
  | { do: "human" };

/** A suggestion box asking for a place; any other combobox is a list of choices. */
const PLACE_BOX_RE = /\b(location|city|town|located|based|live|living|reside|residence|address|where)\b/;

/** Pure: what to do with one question. */
export function planAshbyField(f: AshbyField, answers: CandidateAnswers, eeo: EeoAnswers | null, besideSignature = false, now: Date = new Date()): Plan {
  const n = normalizeLabel(f.label);
  const options = f.options ?? [];
  const unanswered: Plan = f.required ? { do: "human" } : { do: "skip" };
  const choose = (option: string | null): Plan => {
    const i = option === null ? -1 : options.indexOf(option);
    return i >= 0 ? { do: "check", indexes: [i] } : unanswered;
  };

  if (f.kind === "date" && !f.eeoSection && isSignatureDateLabel(f.label, besideSignature)) {
    return answers.autoESign && answers.eSignatureName ? { do: "text", value: formatSignatureDate(undefined, new Date()) } : unanswered;
  }
  if (f.kind !== "file" && f.kind !== "unknown" && f.kind !== "date") {
    const kind = f.kind === "yesno" ? "radio" : f.kind;
    const agreed = mapAcknowledgment(
      { label: f.label, kind, required: f.required, besideSignature, help: f.help, ...(f.options ? { options: f.options } : {}), ...(f.eeoSection ? { eeoSection: true } : {}) },
      answers,
    );
    if (agreed) {
      if (agreed.kind !== "VALUE") return unanswered;
      const ack = agreed.ack;
      if (agreed.value === true) return { do: "check", indexes: [0], ack };
      const value = Array.isArray(agreed.value) ? agreed.value[0] : agreed.value;
      if (typeof value !== "string") return unanswered;
      if (f.kind === "yesno") return /^yes\b/i.test(value) ? { do: "yesno", yes: true, ack } : unanswered;
      if (f.kind === "radio" || f.kind === "checkboxes") {
        const i = options.indexOf(value);
        return i >= 0 ? { do: "check", indexes: [i], ack } : unanswered;
      }
      return { do: "text", value, ack };
    }
  }

  if (!f.eeoSection && (f.kind === "checkbox" || f.kind === "checkboxes")) {
    const graduation = mapGraduationConfirmation({ ...f, kind: f.kind }, answers.educationEnd);
    if (graduation?.kind === "SKIP") return { do: "skip" };
    if (graduation?.kind === "VALUE") {
      if (graduation.value === true) return { do: "check", indexes: [0] };
      return choose(Array.isArray(graduation.value) ? (graduation.value[0] ?? null) : null);
    }
    if (graduation) return unanswered;
  }

  // Essays have no rule: the AI step may draft them, otherwise the human writes them.
  if (f.kind === "textarea" && !isDeadlineQuestion(f.label)) return unanswered;

  if (f.kind === "checkboxes") {
    const boxes = f.eeoSection ? null : mapCheckboxGroup(f, answers);
    if (boxes?.kind !== "VALUE" || !Array.isArray(boxes.value)) return unanswered;
    return { do: "check", indexes: boxes.value.map((o) => options.indexOf(o)), ...(boxes.flag ? { flag: boxes.flag } : {}) };
  }

  if (f.kind === "date") {
    const asked = plainWording(f.label);
    const typed = (iso: string) => `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;
    const start = isStartDateLabel(asked ? normalizeLabel(asked) : n) && /^\d{4}-\d{2}-\d{2}$/.test(answers.earliestStartDate ?? "") ? answers.earliestStartDate! : null;
    // A day gone by is never typed: the next work day is.
    if (start) return { do: "text", value: typed(startDay(start, now)) };
    if (asked !== "Graduation date" && !isGraduationDateLabel(f.label)) return unanswered;
    const end = answers.educationEnd ?? "";
    if (/^\d{4}-\d{2}-\d{2}$/.test(end)) return { do: "text", value: typed(end) };
    // The resume holds a month; a day is never guessed.
    return unanswered;
  }

  if (f.kind === "radio") {
    if (/\bdegree\b/.test(n)) return choose(answers.degree ? degreeLevelOption(answers.degree, options) : null);
    const visa = visaTypeNoneOption(f.label, options, answers);
    if (visa !== undefined) return choose(visa);
    const race = eeo ? mapCombinedRaceOption(f.label, eeo, options) : undefined;
    if (race !== undefined) return choose(race);
  }

  const descriptor: FieldDescriptor = {
    key: f.id,
    label: f.label,
    kind: f.kind === "yesno" ? "radio" : f.kind,
    required: f.required,
    ...(f.options ? { options: f.options } : {}),
    ...(f.eeoSection ? { eeoSection: true } : {}),
    ...(f.help ? { help: f.help } : {}),
  };
  const result: MappingResult = mapField(descriptor, answers, eeo);
  if (result.kind === "SKIP") return { do: "skip" };
  if (result.kind === "FILE") return { do: "resume" };
  if (result.kind !== "VALUE" || typeof result.value !== "string") return unanswered;
  const value = result.value;
  if (f.kind === "yesno") {
    const v = normalizeLabel(value);
    return v === "yes" || v === "no" ? { do: "yesno", yes: v === "yes" } : unanswered;
  }
  if (f.kind === "radio") {
    const plan = choose(value);
    return result.flag && plan.do === "check" ? { ...plan, flag: result.flag } : plan;
  }
  if (f.kind === "select") return options.includes(value) ? { do: "select", option: value, ...(result.flag ? { flag: result.flag } : {}) } : unanswered;
  if (f.kind === "combobox" && result.school) return { do: "school", value, alt: result.alt ?? [] };
  if (f.kind !== "combobox") return { do: "text", value };
  if (PLACE_BOX_RE.test(n) && !isReferralSourceLabel(f.label)) return { do: "location", value };
  return { do: "option", value, alt: result.alt ?? [], match: result.match ?? "exact" };
}

/** The user's past answer for a question the rules left open. Locations and dates are never taken from it. */
function planFromPast(f: AshbyField, answers: readonly LearnedAnswer[]): { plan: Plan; id: string } | null {
  if (f.kind === "combobox" || f.eeoSection) return null;
  const hit = findLearned(f, answers);
  return hit ? planFromHit(f, hit) : null;
}

/** The plan that writes a saved answer. Comboboxes (location, school) stay with the rules. */
function planFromHit(f: AshbyField, hit: LearnedHit): { plan: Plan; id: string } | null {
  if (f.kind === "combobox" || f.eeoSection) return null;
  const values = Array.isArray(hit.value) ? hit.value : [hit.value];
  const first = values[0] ?? "";
  if (f.kind === "text" || f.kind === "textarea" || f.kind === "url" || f.kind === "email" || f.kind === "tel" || f.kind === "date") return { plan: { do: "text", value: first }, id: hit.id };
  if (f.kind === "select") return (f.options ?? []).includes(first) ? { plan: { do: "select", option: first }, id: hit.id } : null;
  if (f.kind === "yesno") {
    const v = normalizeLabel(first);
    return v === "yes" || v === "no" ? { plan: { do: "yesno", yes: v === "yes" }, id: hit.id } : null;
  }
  if (f.kind !== "radio" && f.kind !== "checkboxes" && f.kind !== "checkbox") return null;
  const indexes = values.map((v) => (f.options ?? []).indexOf(v));
  return indexes.every((i) => i >= 0) ? { plan: { do: "check", indexes }, id: hit.id } : null;
}

interface Outcome {
  outcome: string;
  optionsSeen?: number;
  optionsSample?: string[];
}

const labelForLog = (label: string): string => label.replace(/\s+/g, " ").trim().slice(0, 90);

export function createAshbyFiller(opts: AshbyOptions = {}): FormFiller {
  const formWaitMs = opts.formWaitMs ?? 15_000;
  const pollMs = opts.pollMs ?? 500;
  const sleep = opts.sleep ?? realSleep;
  const maxHandoffs = opts.maxHandoffs ?? 5;
  const fieldTimeoutMs = opts.fieldTimeoutMs ?? 8_000;
  const optionWaitMs = opts.optionWaitMs ?? 4_000;
  const settleLoadMs = opts.settleLoadMs ?? 8_000;
  const settleIdleMs = opts.settleIdleMs ?? 6_000;
  const settlePauseMs = opts.settlePauseMs ?? 1_000;
  const postingCapMs = opts.postingCapMs ?? 10_000;

  return {
    matches: isAshbyUrl,
    recheck: async (page) => withValues(page, await readAshbyFields(page, false)),

    run: (ctx) => {
      const actor = new AshbyActor(ctx.page, { fieldTimeoutMs, optionWaitMs, sleep, stuckGraceMs: opts.stuckGraceMs });
      /** AshbyActor's fill, check and this question's own Yes / No button: suggestion boxes stay the user's. */
      const write = (f: AshbyField) => async (values: string[]) => {
        const [first = ""] = values;
        if (values.length !== 1 && f.kind !== "checkboxes") throw new ActionError("REFUSED");
        if (f.kind === "text" || f.kind === "textarea" || f.kind === "url" || f.kind === "email" || f.kind === "tel" || f.kind === "date") return actor.fillText(f.selector, first);
        if (f.kind === "select") {
          const at = exactOptionIndex(f.options ?? [], first);
          if (at === null) throw new ActionError("NO_OPTION");
          return actor.selectOption(f.selector, f.options![at]!);
        }
        if (f.kind === "yesno") {
          const answer = normalizeLabel(first);
          if (answer !== "yes" && answer !== "no") throw new ActionError("NO_OPTION");
          return actor.answerYesNo(f.selector, answer === "yes");
        }
        // Only a consent the user tapped gets here with one box (field-fix.ts).
        if (f.kind === "checkbox") return actor.checkChoice(f.selector, 0);
        if (f.kind !== "radio" && f.kind !== "checkboxes") throw new ActionError("REFUSED");
        const indexes = values.map((v) => exactOptionIndex(f.options ?? [], v));
        if (!indexes.every((i): i is number => i !== null)) throw new ActionError("NO_OPTION");
        for (const i of indexes) await actor.checkChoice(f.selector, i);
      };
      const targets = async () =>
        (await readAshbyFields(ctx.page, false)).map((f) => ({ label: f.label, kind: f.kind, eeo: f.eeoSection, selector: f.selector, write: write(f) }));
      return withFieldFix(withCoverLetter(ctx, sleep, (cover) => withResumeSwap(ctx, sleep, (slot) => steps(ctx, slot, cover))), (request) =>
        fixField(request, {
          sleep,
          read: async () => withValues(ctx.page, await readAshbyFields(ctx.page, false)),
          targets,
        }),
        (label) => focusField(label, { page: ctx.page, targets }),
      );
    },
  };

  async function* steps({ page, jobUrl, signal, profile, eeo: eeoIn, log: logIn, ai, report, onDescription, learned, prepared, corrected, snapshot, formSeen, eyes, timeZone, userEdits }: FillerContext, slot: ResumeSlot, cover: CoverSlot): AsyncGenerator<StepResult> {
    bindReadSignal(page, signal);
      const log: AutomationLog = logIn ?? (() => undefined);
      const eeo = eeoIn ?? null;
      const actor = new AshbyActor(page, { fieldTimeoutMs, optionWaitMs, sleep, stuckGraceMs: opts.stuckGraceMs, onStuck: () => log("ashby.actor_stuck") });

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
        throw new HandoffCapError("Ashby page still blocked after repeated human handoffs");
      }

      signal.throwIfAborted();
      // Only for the AI step: the description is on the Overview tab, before /application.
      const startedAt = Date.now();
      const posting = ai
        ? await visitForDescription(page, ashbyPostingUrl(jobUrl), { selectors: ASHBY_DESCRIPTION, bodyFallback: true }, { ats: "ashby", signal, log, sleep, settleLoadMs, settleIdleMs, capMs: postingCapMs })
        : null;
      const postingMs = Date.now() - startedAt;
      if (posting) await onDescription?.(posting);
      const formStartedAt = Date.now();
      await gotoWithRetry(page, ashbyApplicationUrl(jobUrl), { sleep, signal, log });
      await page.waitForLoadState("domcontentloaded");
      yield* clearBlockers();

      const polls = Math.max(1, Math.ceil(formWaitMs / pollMs));
      for (let i = 0; (await steadyRead(page, () => page.locator(FIELD_ENTRY_SELECTOR).count())) === 0; i++) {
        signal.throwIfAborted();
        if (i >= polls) throw new FormNotFoundError("Ashby application form not found on the page");
        await sleep(pollMs);
      }
      const loaded = await boundedWait(() => page.waitForLoadState("load"), settleLoadMs);
      const idle = await boundedWait(() => page.waitForLoadState("networkidle"), settleIdleMs);
      signal.throwIfAborted();
      await sleep(settlePauseMs);
      log("ashby.settle", { settled: loaded && idle });
      log("ashby.timing", { postingMs, formMs: Date.now() - formStartedAt });
      yield* clearBlockers();

      const fields = await readAshbyFields(page, true);
      log("ashby.fields_found", { count: fields.length });
      await formSeen?.(fields);
      if (fields.length === 0) throw new FormNotFoundError("Ashby form has no recognizable fields");
      yield { kind: "CONTINUE" };

      const needHuman = new Set<string>();
      const flagHuman = (f: AshbyField) => {
        if (f.required) needHuman.add(f.id);
      };
      const outcomes = new Map<string, Outcome>();
      const done: Array<{ field: AshbyField; plan: Plan }> = [];

      const degrade = (f: AshbyField, e: ActionError) => {
        log("ashby.field_degraded", { code: e.code, kind: f.kind, required: f.required });
        const eeoField = f.eeoSection || isEeoLabel(f.label);
        outcomes.set(f.id, {
          outcome: `DEGRADED:${e.code}`,
          ...(!eeoField && e.optionsSeen !== undefined ? { optionsSeen: e.optionsSeen } : {}),
          ...(!eeoField && e.optionsSample !== undefined ? { optionsSample: e.optionsSample } : {}),
        });
        flagHuman(f);
      };

      /** The one path every fill (and the single refill) takes: AshbyActor only. */
      async function apply(f: AshbyField, plan: Plan): Promise<void> {
        switch (plan.do) {
          case "text":
            await actor.fillText(f.selector, plan.value);
            break;
          case "location":
            await actor.pickLocation(f.selector, plan.value);
            break;
          case "school":
            // The review shows what was actually picked.
            plan.value = await actor.pickSchool(f.selector, plan.value, plan.alt);
            break;
          case "option":
            // The review shows what was actually picked.
            plan.value = await actor.pickOption(f.selector, plan.value, plan.alt, plan.match);
            break;
          case "select":
            await actor.selectOption(f.selector, plan.option);
            break;
          case "yesno":
            await actor.answerYesNo(f.selector, plan.yes);
            break;
          case "check":
            for (const i of plan.indexes) await actor.checkChoice(f.selector, i);
            break;
          default:
            throw new ActionError("REFUSED");
        }
      }

      const readNow = async () => new Map((await readAshbyFields(page, false)).map((r) => [r.id, r]));

      // Resume first: if the page reacts to the upload, the fill and verify passes below come after it.
      const fromPast = new Map<string, string>();
      // Wordings no rule knows: the model may name which rule's question they ask (never the answer).
      const via = await intentLabels(
        ai,
        profile.answers,
        fields.filter((f) => !f.filled && !f.eeoSection && !corrected?.(f)).map((f) => ({ key: f.id, label: f.label, kind: f.kind, required: f.required, options: f.options, help: f.help })),
        { signal, log },
      );
      const viaIntent = new Set<string>();
      // The disability form's name and date are its signature: left out of everything below, signed at the end or not at all.
      const signatureBoxes = await findDisabilityBoxes(page, fields.map((f) => ({ selector: f.selector, label: f.label })));
      /** Follow-up questions: rules only, and only once the answer above meets their condition. */
      const children = new Map<string, ChildState>();
      const hits = new Map<string, LearnedHit>();
      /** Fields the user's correction speaks for: no other route may answer them. */
      const held = new Set<string>();
      const planOf = (field: AshbyField) => {
        const i = fields.indexOf(field);
        const labels = fields.map((f) => f.label);
        let plan = planAshbyField(field, profile.answers, eeo, isBesideSignature(labels, i));
        const canonical = via.get(field.id);
        if (plan.do === "human" && canonical) {
          const again = planAshbyField({ ...field, label: canonical }, profile.answers, eeo, isBesideSignature(labels, i));
          if (again.do !== "human" && again.do !== "skip") {
            plan = again;
            viaIntent.add(field.id);
          }
        }
        const found = plan.do === "resume" ? null : (corrected?.(field) ?? null);
        if (found) {
          held.add(field.id);
          const mine = found.do === "answer" ? planFromHit(field, found.hit) : null;
          if (mine) fromPast.set(field.id, mine.id);
          return { field, plan: mine?.plan ?? ({ do: field.required ? "human" : "skip" } satisfies Plan), ruled: null };
        }
        // A parked form's own answer beats the rules.
        const hit = plan.do === "resume" ? null : replayed(null, field.required, prepared?.(field) ?? null, plan.do !== "human" && plan.do !== "skip");
        if (hit) hits.set(field.id, hit);
        const saved = hit ? planFromHit(field, hit) : null;
        const past = saved ?? (plan.do === "human" || plan.do === "skip" ? planFromPast(field, learned?.answers ?? []) : null);
        if (past) fromPast.set(field.id, past.id);
        return { field, plan: past?.plan ?? plan, ruled: saved ? plan : null };
      };
      const plans = fields.map(planOf);
      /** A replayed answer that will not go in gives way to the rule's own. */
      const fallback = new Map<string, Plan>(plans.flatMap(({ field, plan, ruled }) => (ruled && plan !== ruled && ruled.do !== "human" && ruled.do !== "skip" ? [[field.id, ruled] as const] : [])));
      const coverFields: AshbyField[] = [];
      await eyes?.before(fields.filter((f) => !f.filled && f.kind !== "file").map((f) => f.selector));
      const queue = [...plans].sort((a, b) => Number(b.plan.do === "resume") - Number(a.plan.do === "resume"));
      const reveal = revealer({
        fields,
        keyOf: (f) => f.id,
        read: () => readAshbyFields(page, true),
        written: () => done.length,
        settle: () => sleep(pollMs),
        add: (fresh) => {
          for (const added of fresh.map(planOf)) {
            queue.push(added);
            if (added.ruled && added.plan !== added.ruled && added.ruled.do !== "human" && added.ruled.do !== "skip") fallback.set(added.field.id, added.ruled);
          }
        },
      });
      for (let next = 0; next < queue.length || (await reveal()); next++) {
        const { field: f, plan: planned, ruled } = queue[next]!;
        signal.throwIfAborted();
        let plan = planned;
        if (f.filled) {
          outcomes.set(f.id, { outcome: "ALREADY_FILLED" });
          continue; // never overwrite something already there
        }
        if (signatureBoxes.has(f.selector)) {
          outcomes.set(f.id, { outcome: f.required ? "NEEDS_HUMAN_MAPPER" : "SKIPPED" });
          flagHuman(f);
          continue;
        }
        if (cover.on && !f.eeoSection && isCoverLetterField(f)) {
          coverFields.push(f);
          continue;
        }
        // Decided here, after the question above was answered.
        const child = plan.do === "resume" ? null : await followUpState(page, fields, fields.indexOf(f));
        if (child) {
          children.set(f.id, child);
          const own = fromPast.has(f.id) && (held.has(f.id) ? child.gate === "MET" : replayed(child, f.required, hits.get(f.id) ?? null, true) !== null);
          if (!own) {
            plan = ruled ?? planned;
            fromPast.delete(f.id);
            fallback.delete(f.id);
            const value = plan.do === "text" ? plan.value : plan.do === "select" ? plan.option : plan.do === "yesno" ? (plan.yes ? "Yes" : "No") : "";
            const open = plan.do !== "human" && plan.do !== "skip";
            const refused = child.gate !== "MET" || (open && gatedResult(child, f, { kind: "VALUE", value }).kind !== "VALUE");
            const na = notApplicableText(child, f);
            const heard = otherSourceText(child, f, profile.answers.referralSource);
            if (heard) plan = { do: "text", value: heard };
            else if (na) plan = { do: "text", value: na, flag: "check" };
            else if (refused) plan = f.required ? { do: "human" } : { do: "skip" };
          }
        }
        if (plan.do === "skip") {
          outcomes.set(f.id, { outcome: "SKIPPED" });
          continue;
        }
        if (plan.do === "human") {
          outcomes.set(f.id, { outcome: "NEEDS_HUMAN_MAPPER" });
          flagHuman(f);
          continue;
        }
        try {
          if (plan.do === "resume") {
            slot.use({
              label: f.label,
              inputSelector: `${f.selector} input[type="file"]`,
              present: async () => (await readNow()).get(f.id)?.selector === f.selector,
              upload: (file) => actor.uploadResume(f.selector, file),
            });
            if (!profile.resume) {
              outcomes.set(f.id, { outcome: "RESUME_MISSING" });
              flagHuman(f);
              continue;
            }
            await actor.uploadResume(f.selector, profile.resume);
            let stuck = false;
            for (let i = 0; i < 10 && !stuck; i++) {
              signal.throwIfAborted();
              stuck = (await readNow()).get(f.id)?.filled === true;
              if (!stuck) await sleep(500);
            }
            if (!stuck) throw new ActionError("NOT_STUCK");
            outcomes.set(f.id, { outcome: "RESUME_UPLOADED" });
          } else {
            await apply(f, plan);
            outcomes.set(f.id, { outcome: "FILLED" });
            done.push({ field: f, plan });
          }
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          const ruled = fallback.get(f.id);
          fallback.delete(f.id);
          if (ruled) {
            fromPast.delete(f.id);
            try {
              await apply(f, ruled);
              outcomes.set(f.id, { outcome: "FILLED" });
              done.push({ field: f, plan: ruled });
              continue;
            } catch (again) {
              signal.throwIfAborted();
              if (!(again instanceof ActionError)) throw again;
            }
          }
          degrade(f, e);
        }
      }

      slot.done();

      // ---- the saved answer is worded unlike every option ----
      const equivalents = fields.flatMap((f): EquivalenceItem[] => {
        const outcome = outcomes.get(f.id)?.outcome;
        if ((outcome !== "NEEDS_HUMAN_MAPPER" && outcome !== "DEGRADED:NO_OPTION") || f.kind !== "radio" || f.eeoSection || isEeoLabel(f.label) || children.has(f.id) || held.has(f.id)) return [];
        const choice = ruleChoice({ key: f.id, label: via.get(f.id) ?? f.label, kind: "radio", required: f.required, ...(f.options ? { options: f.options } : {}) }, profile.answers);
        if (!choice) return [];
        return [
          {
            key: f.id,
            choice,
            options: f.options,
            apply: async (option) => {
              const plan: Plan = { do: "check", indexes: [(f.options ?? []).indexOf(option)] };
              await apply(f, plan);
              done.push({ field: f, plan });
            },
          },
        ];
      });
      const matched = await runEquivalenceStep(ai, equivalents, { signal, log });
      for (const id of matched.keys()) {
        outcomes.set(id, { outcome: "FILLED" });
        needHuman.delete(id);
      }

      // ---- cover letter: only an approved one (cover-letter.ts) ----
      for (const f of coverFields) {
        signal.throwIfAborted();
        const outcome = await cover.handle({
          label: f.label,
          kind: f.kind === "file" ? "file" : "textarea",
          required: f.required,
          present: async () => (await readNow()).get(f.id)?.selector === f.selector,
          write: (letter) => (f.kind === "file" ? actor.uploadResume(f.selector, letter.file) : actor.fillText(f.selector, letter.text)),
          filled: async () => (await readNow()).get(f.id)?.filled === true,
          parked: f.kind === "textarea" ? [prepared?.(f)?.value].flat()[0]?.toString() : undefined,
        });
        outcomes.set(f.id, { outcome });
        if (outcome === "COVER_MISSING" || outcome === "COVER_FAILED") flagHuman(f);
      }
      cover.done();

      // ---- verify and refill ONCE ----
      signal.throwIfAborted();
      let latest = await readNow();
      const lost = done.filter(({ field }) => latest.get(field.id)?.filled !== true);
      log("ashby.refill", { count: lost.length });
      for (const { field, plan } of lost) {
        signal.throwIfAborted();
        const ruled = fallback.get(field.id);
        if (ruled) fromPast.delete(field.id);
        try {
          await apply(field, ruled ?? plan);
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          degrade(field, e);
        }
      }
      if (lost.length > 0) {
        latest = await readNow();
        for (const { field } of lost) if (latest.get(field.id)?.filled !== true) degrade(field, new ActionError("NOT_STUCK"));
      }

      const aiRedo = new Map<string, Redo>();
      const aiUnknown = new Set<string>();
      // ---- AI step: what the rules could not answer (blocked categories are filtered inside runAiStep) ----
      let aiDetail: string | undefined;
      if (ai) {
        const candidates = fields.flatMap((f): AiCandidate[] => {
          if (signatureBoxes.has(f.selector) || children.has(f.id) || held.has(f.id)) return [];
          const outcome = outcomes.get(f.id)?.outcome;
          const required = needHuman.has(f.id) && (outcome === "NEEDS_HUMAN_MAPPER" || outcome === "DEGRADED:NO_OPTION");
          if (!required && (f.filled || f.eeoSection || isEeoLabel(f.label) || !optionalForAi(f, outcome))) return [];
          if (f.kind !== "text" && f.kind !== "textarea" && f.kind !== "yesno" && f.kind !== "radio" && f.kind !== "checkboxes" && f.kind !== "checkbox") return [];
          const kind = f.kind;
          const options = f.options ?? [];
          return [
            {
              question: {
                id: f.id,
                label: f.label,
                kind,
                required: f.required,
                multi: kind === "checkboxes",
                ...(f.options ? { options: f.options } : {}),
                ...(f.maxLength ? { maxLength: f.maxLength } : {}),
                ...(f.eeoSection ? { eeoSection: true } : {}),
                ...(f.help ? { help: f.help } : {}),
              },
              apply: async (answer) => {
                const first = answer[0] ?? "";
                if (kind === "text" || kind === "textarea") return apply(f, { do: "text", value: first });
                if (kind === "yesno") {
                  const v = normalizeLabel(first);
                  if (v !== "yes" && v !== "no") throw new ActionError("NO_OPTION");
                  return apply(f, { do: "yesno", yes: v === "yes" });
                }
                const indexes = answer.map((a) => options.indexOf(a));
                if (indexes.some((i) => i < 0)) throw new ActionError("NO_OPTION");
                return apply(f, { do: "check", indexes });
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
              latest = await readNow();
              return new Set(ids.filter((id) => latest.get(id)?.filled === true));
            },
          });
          for (const id of result.unknown) aiUnknown.add(id);
          for (const id of result.answered) {
            needHuman.delete(id);
            outcomes.set(id, { outcome: "AI_ANSWERED" });
          }
          for (const [id, w] of result.written) aiRedo.set(id, w);
          aiDetail = aiReviewDetail(result.labels, ai.usage());
          latest = await readNow();
        }
      }

      // ---- self-check: everything written still holds its answer, or it is the user's ----
      const redo = new Map<string, Redo>(aiRedo);
      for (const { field, plan } of done) {
        if (outcomes.get(field.id)?.outcome !== "FILLED") continue;
        const expected =
          plan.do === "text" ? [plan.value] : plan.do === "select" ? [plan.option] : plan.do === "yesno" ? [plan.yes ? "Yes" : "No"] : plan.do === "check" ? plan.indexes.map((i) => field.options?.[i] ?? "") : undefined;
        redo.set(field.id, { expected, write: () => apply(field, plan) });
      }
      let written: Answer[] = [];
      const unstuck = await finalCheck(redo, { keep: (answers) => void (written = answers), page, signal, log, eyes, read: async () => [...(await readNow()).values()].map((r) => ({ ...r, key: r.id })) });
      for (const id of unstuck) {
        const field = fields.find((f) => f.id === id);
        if (field) degrade(field, new ActionError("NOT_STUCK"));
      }
      // ---- vision help for a required field that would not go in; the answer is still the rules' ----
      for (const { field, plan } of plans) {
        if (field.eeoSection || isEeoLabel(field.label) || !("value" in plan) || typeof plan.value !== "string") continue;
        if (!/^DEGRADED:(NO_OPTION|NOT_STUCK|TIMEOUT|APPLY_TIMEOUT)$/.test(outcomes.get(field.id)?.outcome ?? "")) continue;
        if (!(await eyes?.rescue({ label: field.label, selector: field.selector, kind: field.kind, required: field.required, values: [plan.value] }))) continue;
        outcomes.set(field.id, { outcome: "FILLED" });
        done.push({ field, plan });
        needHuman.delete(field.id);
      }

      // ---- the disability form's own name and date (domain/disability-signature.ts) ----
      const signed = new Set<string>();
      if (signatureBoxes.size > 0 && maySignDisability(profile.answers, eeo)) {
        latest = await readNow();
        const answered = done.some(({ field }) => (field.eeoSection || isEeoLabel(field.label)) && isDisabilityQuestion(field.label, field.options) && !fromPast.has(field.id) && outcomes.get(field.id)?.outcome === "FILLED" && latest.get(field.id)?.filled === true);
        for (const f of answered ? fields : []) {
          const box = signatureBoxes.get(f.selector);
          if (!box || latest.get(f.id)?.filled !== false) continue;
          const plan: Plan = { do: "text", value: disabilitySignatureValue(box, profile.answers, { now: new Date(), timeZone }) };
          try {
            await apply(f, plan);
            outcomes.set(f.id, { outcome: "FILLED" });
            done.push({ field: f, plan });
            signed.add(f.id);
            needHuman.delete(f.id);
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
            degrade(f, e);
          }
        }
        if (signed.size > 0) latest = await readNow();
      }

      // ---- per-field diagnostics (labels and outcomes only) ----
      /** What the review screen says about one field. */
      function reviewOf(f: AshbyField, outcome: string): [FillOutcome, FillSource, string | readonly string[] | undefined] {
        if (outcome === "ALREADY_FILLED") return ["FILLED", "page", undefined];
        if (outcome === "RESUME_UPLOADED") return ["FILLED", "profile", profile.resume?.name];
        if (outcome.startsWith("DEGRADED:")) return ["FAILED", "none", undefined];
        const plan = done.find((d) => d.field.id === f.id)?.plan;
        if (outcome !== "FILLED" || !plan) return [unfilledOutcome(f.required), "none", undefined];
        const value =
          plan.do === "text" || plan.do === "location" || plan.do === "school"
            ? plan.value
            : plan.do === "select"
              ? plan.option
            : plan.do === "yesno"
              ? plan.yes
                ? "Yes"
                : "No"
              : plan.do === "check"
                ? plan.indexes.map((i) => f.options?.[i] ?? "").filter(Boolean)
                : undefined;
        return ["FILLED", fromPast.has(f.id) ? "past_answer" : ruleSource(f.label), value];
      }

      const onPage = await readPageAnswers(
        page,
        signal,
        fields.flatMap((f) => {
          if (outcomes.get(f.id)?.outcome !== "ALREADY_FILLED" || f.eeoSection || isEeoLabel(f.label) || f.kind === "file") return [];
          const mine = planAshbyField(f, profile.answers, null, false);
          const value = mine.do === "text" || mine.do === "location" || mine.do === "school" || mine.do === "option" ? mine.value : mine.do === "select" ? mine.option : mine.do === "yesno" ? (mine.yes ? "Yes" : "No") : null;
          return [{ field: f, ruled: value === null ? { kind: "SKIP" as const } : { kind: "VALUE" as const, value } }];
        }),
      );
      const closest = new Map(equivalents.map((e) => [e.key, e.choice.values[0]]));

      const counts: Record<string, number> = {};
      for (const f of fields) {
        const o = outcomes.get(f.id) ?? { outcome: "SKIPPED" };
        counts[o.outcome] = (counts[o.outcome] ?? 0) + 1;
        const filledPlan = done.find((d) => d.field.id === f.id)?.plan;
        if (o.outcome === "FILLED" && filledPlan && (filledPlan.do === "text" || filledPlan.do === "yesno" || filledPlan.do === "check")) {
          for (const category of filledPlan.ack ?? []) log("ashby.auto_ack", { category });
        }
        log("ashby.field", {
          label: labelForLog(f.label),
          kind: f.kind,
          required: f.required,
          filled: latest.get(f.id)?.filled ?? f.filled,
          outcome: o.outcome,
          ...(o.optionsSeen !== undefined ? { optionsSeen: o.optionsSeen } : {}),
          ...(o.optionsSample !== undefined ? { optionsSample: o.optionsSample } : {}),
        });
        // AI answers were reported by the AI step itself.
        if (report && o.outcome !== "AI_ANSWERED" && !o.outcome.startsWith("COVER_")) {
          const [outcome, source, value] = reviewOf(f, o.outcome);
          report(reportEntry({
            ...(signed.has(f.id) ? { signed: true } : {}),
            label: f.label, help: f.help, kind: f.kind, required: f.required, outcome, source: f.eeoSection || isEeoLabel(f.label) ? "eeo" : source, value,
            intent: o.outcome === "FILLED" && (viaIntent.has(f.id) || (matched.has(f.id) && via.has(f.id))) && !fromPast.has(f.id),
            matched: o.outcome === "FILLED" && matched.has(f.id) ? "equivalence" : undefined,
            flag: o.outcome === "FILLED" && filledPlan?.do === "check" || filledPlan?.do === "text" ? filledPlan.flag : undefined,
            note: o.outcome === "FILLED" ? undefined : (children.get(f.id)?.note ?? (aiUnknown.has(f.id) ? UNKNOWN_ABOUT_YOU : undefined)),
            ...(o.outcome === "ALREADY_FILLED" ? pageReport(onPage.get(f.selector)) : {}),
            ...(o.outcome === "FILLED" ? receiptFrom(viaIntent.has(f.id) || matched.has(f.id) ? via.get(f.id) : undefined, matched.has(f.id) ? closest.get(f.id) : undefined) : {}),
          }));
        }
        if (!f.eeoSection && !isEeoLabel(f.label)) await snapshot?.({ selector: f.selector, label: f.label, kind: f.kind, outcome: o.outcome, required: f.required, list: actor.lists.of(f.selector) });
      }
      log("ashby.summary", counts);
      for (const [id, answerId] of fromPast) if (outcomes.get(id)?.outcome === "FILLED") learned?.used(answerId);
      yield { kind: "CONTINUE" };

      // Follow-up questions an answer revealed are not filled; required ones go to the human.
      const known = new Set(fields.map((f) => f.id));
      for (const f of latest.values()) {
        if (known.has(f.id) || !f.required || f.filled) continue;
        needHuman.add(f.id);
        report?.(reportEntry({ label: f.label, help: f.help, kind: f.kind, required: true, outcome: "NEEDS_YOU", source: "none" }));
      }

      if (needHuman.size > 0) {
        const ids = [...needHuman];
        log("ashby.needs_human_fields", { count: ids.length });
        yield {
          kind: "NEEDS_HUMAN",
          reason: "UNKNOWN_FIELD",
          ...(aiDetail ? { detail: aiDetail } : {}),
          // Read-only: every field we could not answer must now hold a value.
          isResolved: async (p) => {
            const now = new Map((await readAshbyFields(p, false)).map((r) => [r.id, r]));
            return ids.every((id) => now.get(id)?.filled === true);
          },
        };
      }

      // ---- final review: a human presses Submit. We only watch for the success state. ----
      // No cap here: each turn takes a tap of the user's, and the wait clocks bound it. A finished form is never failed.
      const source: ProofSource = {
        read: async (p) => valuedRead(p, await readAshbyFields(p, false)),
        answers: () => written,
      };
      const asked = new Set([...latest.values()].flatMap((f) => (needHuman.has(f.id) ? [proofLabel(f.label)] : [])));
      for (;;) {
        signal.throwIfAborted();
        if (await ashbyConfirmationShown(page)) {
          yield { kind: "SUBMITTED" };
          return;
        }
        const proof = yield* proveBeforeReady({ page, source, signal, log, sleep, edits: userEdits, report, asked });
        // The user was asked about a field and may have sent it themselves meanwhile: look again from the top.
        if (proof.askedUser) continue;
        yield {
          kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", proof, isResolved: ashbyConfirmationShown, ...(aiDetail ? { detail: aiDetail } : {}),
          submit: { ats: "ashby", recheck: async (p) => withValues(p, await readAshbyFields(p, false)) },
        };
      }
  }
}

export const ashbyFiller = createAshbyFiller();
