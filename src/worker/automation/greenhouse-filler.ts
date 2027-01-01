import { mapCheckboxGroup } from "@/domain/checkbox-groups";
import { withFieldHelp } from "./field-help";
import { shapeError } from "./shape-error";
import { disabilitySignatureValue, isDisabilityQuestion, maySignDisability } from "@/domain/disability-signature";
import { revealer } from "./reveal";
import { employmentAnswer, employmentField, historyInstructionChoice, isHistoryAddInstruction } from "@/domain/employment-history";
import { followUpState, gatedResult, replayed, type ChildState } from "./follow-up-step";
import { findDisabilityBoxes } from "./disability-form";
import { FormNotFoundError, HandoffCapError } from "./form-not-found";
import { gotoWithRetry } from "./navigation";
import { isBesideSignature, isDemographicConsentLabel } from "@/domain/acknowledgments";
import { isEeoLabel, mapField, ruleChoice, type FieldDescriptor, type MappingResult } from "@/domain/form-field-mapping";
import { chooseSelectOption } from "@/domain/select-choice";
import type { EeoPick } from "@/domain/eeo-mapping";
import { UNKNOWN_ABOUT_YOU, reportEntry, ruleSource, unfilledOutcome, type FillOutcome, type FillSource, REPORT_MAX_OPTIONS, REPORT_OPTION_MAX } from "@/domain/fill-report";
import { exactOptionIndex, findLearned, type LearnedHit } from "@/domain/learned-answers";
import { pickSavedAnswer } from "@/domain/saved-answers";
import { chooseSavedOption, searchTextFor, SHOWS_PICKED } from "@/domain/saved-choice";
import { aiReviewDetail, optionalForAi, runAiStep, type AiCandidate } from "./ai-step";
import { actorWrite, fixField, withFieldFix } from "./field-fix";
import { focusField } from "./field-focus";
import { pageReport, readPageAnswers, receiptFrom } from "./page-value";
import { detectCaptcha } from "./detect";
import { intentLabels } from "../ai/intent";
import { runEquivalenceStep, type EquivalenceItem } from "./equivalence-step";
import { isCoverLetterField } from "@/domain/cover-letter";
import { withCoverLetter, type CoverSlot } from "./cover-letter";
import { ActionError, GuardedActor, offeredOptions, RESUME_FILE_GROUP, type ActorConfig, type MenuDiag, type MenuVia } from "./greenhouse/actions";
import { tagEmploymentAdd } from "./greenhouse/employment";
import { boardFromHtml, boardFromIframeSrc, embedFormUrl, ghJobId, type EmbedBoard } from "./greenhouse/embed";
import {
  APPLICATION_FORM_SELECTOR,
  enumerateFormFields,
  rawFieldsSchema,
  tagApplyControl,
  visibleChallenge,
  type RawField,
} from "./greenhouse/enumerate";
import { boundedWait } from "./greenhouse/settle";
import { GREENHOUSE_DESCRIPTION, readJobDescription } from "./job-description";
import { withValues } from "./recheck";
import { proofLabel, proveBeforeReady, valuedRead, type Answer, type ProofSource } from "./proof";
import { expectedOf, finalCheck, type Redo } from "./self-check";
import { withResumeSwap, type ResumeSlot } from "./resume-swap";
import type { AutomationLog, FillerContext, FormFiller, PageLike, StepResult } from "./types";
import { bindReadSignal, steadyRead } from "./steady-read";

/**
 * Greenhouse hosted boards (job-boards / boards, US and EU, including /embed/job_app) and company career pages that
 * embed Greenhouse (any https URL with a numeric gh_jid): the company page is only read (plus at most its one "Apply"
 * click) to find the board token, then the same form is filled on the Greenhouse embed URL.
 *
 * HARD RULES (see CLAUDE.md "Form filling"): this adapter never submits. It fills what the profile can answer, hands
 * unknown required fields and the CAPTCHA to a human, and always ends at a FINAL_REVIEW handoff. The only page actions
 * are in GuardedActor.
 */

const HOSTS = new Set(["job-boards.greenhouse.io", "boards.greenhouse.io", "job-boards.eu.greenhouse.io", "boards.eu.greenhouse.io"]);

/** In-page: brings the embed's box into view. Changes nothing. */
function revealEmbed(): void {
  document.querySelector("#grnhse_app")?.scrollIntoView({ block: "center" });
}

export function isGreenhouseHost(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && HOSTS.has(u.hostname.toLowerCase());
}

export function isGreenhouseUrl(url: string): boolean {
  return isGreenhouseHost(url) || ghJobId(url) !== null;
}

// Roblox wraps it in #grnhse_app; Stripe's apply page puts the iframe directly in its own layout.
const EMBED_IFRAME_SELECTOR = 'iframe[src*="greenhouse.io/embed/job_app"]';

export interface GreenhouseOptions {
  /** How long to wait for the form to appear (default 15s). */
  formWaitMs?: number;
  pollMs?: number;
  /** Budget for each single field action (default 8s). */
  fieldTimeoutMs?: number;
  /** Grace for a timed-out field action to finish before the actor stops acting. */
  stuckGraceMs?: number;
  optionWaitMs?: number;
  /** Settle before filling: bounded waits for load state "load" and "networkidle" (defaults 8s / 6s), then a pause (default 1s). */
  settleLoadMs?: number;
  settleIdleMs?: number;
  settlePauseMs?: number;
  /** Company pages: how long to wait for the embedded form's iframe after "Apply" (default 10s). */
  embedWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Cap on repeated handoffs of the same kind, so nothing can loop forever. */
  maxHandoffs?: number;
}

/** More jobs than this are the user's to add. */
const MAX_JOBS = 10;

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** esbuild/tsx "keepNames" wraps inner functions in __name(); the page has no such helper. Idempotent, DOM untouched. */
export function installNameShim(): void {
  const g = globalThis as { __name?: (f: unknown) => unknown };
  if (typeof g.__name !== "function") g.__name = (f: unknown) => f;
}

/** Marks the page's own "Apply" control, if it has one. */
function offersApply(page: PageLike): Promise<unknown> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    return page.evaluate(tagApplyControl, undefined);
  });
}

export async function readFormFields(page: PageLike, tag: boolean): Promise<RawField[]> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    const raw = await page.evaluate(enumerateFormFields, { tag });
    const parsed = rawFieldsSchema.safeParse(raw);
    if (!parsed.success) throw shapeError("Greenhouse form enumeration", parsed.error);
    // The same boxes repeat once per job: the entry is part of the question.
    const named = parsed.data.map((f) => {
      const job = employmentField(f.selector);
      return job ? { ...f, label: `${f.label} (Work Experience ${job.index + 1})` } : f;
    });
    return withFieldHelp(page, named);
  });
}

export async function challengeShowing(page: PageLike): Promise<boolean> {
  return steadyRead(page, async () => {
    // detectCaptcha also matches Greenhouse's invisible reCAPTCHA badge frame, which is always present, so a hit only
    // counts when a challenge is actually visible or the page says so.
    if (!(await detectCaptcha(page))) return false;
    if ((await page.locator("[data-applyos-captcha]").count()) > 0) return true;
    if ((await page.content()).toLowerCase().includes("verify you are human")) return true;
    await page.evaluate(installNameShim, undefined);
    return page.evaluate(visibleChallenge, undefined);
  });
}

export async function loginWall(page: PageLike): Promise<boolean> {
  return steadyRead(page, async () => {
    if (/\/(login|sign_in|users\/sign_in)(\/|\?|$)/.test(new URL(page.url()).pathname)) return true;
    return (await page.locator('input[type="password"]').count()) > 0;
  });
}

/** Read-only: a Greenhouse confirmation is on screen. */
export async function confirmationShown(page: PageLike): Promise<boolean> {
  return steadyRead(page, async () => {
    if (page.url().includes("/confirmation")) return true;
    const html = (await page.content()).toLowerCase();
    return html.includes("thank you for applying") || html.includes("application has been submitted");
  });
}

type Handoff = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

function toDescriptor(f: RawField & { kind: FieldDescriptor["kind"] }): FieldDescriptor {
  return {
    key: f.selector,
    label: f.label,
    kind: f.kind,
    required: f.required,
    ...(f.options ? { options: f.options } : {}),
    ...(f.multi ? { multi: true } : {}),
    ...(f.eeoSection ? { eeoSection: true } : {}),
    ...(f.placeholder ? { placeholder: f.placeholder } : {}),
    ...(f.help ? { help: f.help } : {}),
  };
}

/** A checkbox group is answered from the saved languages or graduation date; any other group is the human's. */
/** The page's self-ID section is never answered as an ordinary group. */
const mapBoxes = (f: RawField, answers: FillerContext["profile"]["answers"]): MappingResult =>
  f.eeoSection && !isDemographicConsentLabel(f.label) ? (f.required ? { kind: "NEEDS_HUMAN", reason: "UNSUPPORTED_FIELD" } : { kind: "SKIP" }) : mapCheckboxGroup(f, answers);

const hasKind = (f: RawField): f is RawField & { kind: FieldDescriptor["kind"] } => f.kind !== "checkboxes";

const LABEL_MAX_CHARS = 90;

function labelForLog(label: string): string {
  return label.replace(/\s+/g, " ").trim().slice(0, LABEL_MAX_CHARS);
}

interface FieldOutcome {
  outcome: string;
  optionsSeen?: number;
  optionsSample?: string[];
  via?: MenuVia;
  diag?: MenuDiag;
}

function degraded(e: ActionError): FieldOutcome {
  return {
    outcome: `DEGRADED:${e.code}`,
    ...(e.optionsSeen !== undefined ? { optionsSeen: e.optionsSeen } : {}),
    ...(e.optionsSample !== undefined ? { optionsSample: e.optionsSample } : {}),
    ...(e.via !== undefined ? { via: e.via } : {}),
    ...(e.diag !== undefined ? { diag: e.diag } : {}),
  };
}

export function createGreenhouseFiller(opts: GreenhouseOptions = {}): FormFiller {
  const formWaitMs = opts.formWaitMs ?? 15_000;
  const pollMs = opts.pollMs ?? 500;
  const sleep = opts.sleep ?? realSleep;
  const maxHandoffs = opts.maxHandoffs ?? 5;
  const fieldTimeoutMs = opts.fieldTimeoutMs ?? 8_000;
  const optionWaitMs = opts.optionWaitMs ?? 4_000;
  const settleLoadMs = opts.settleLoadMs ?? 8_000;
  const settleIdleMs = opts.settleIdleMs ?? 6_000;
  const settlePauseMs = opts.settlePauseMs ?? 1_000;
  // The page's own embed script can be very late (a slow server, a consent banner).
  const embedWaitMs = opts.embedWaitMs ?? 25_000;

  /** The embed board named by the page: the injected iframe first, else any Greenhouse embed URL in the document. */
  async function findBoard(page: PageLike): Promise<EmbedBoard | null> {
    // A lazy embed only loads once its box is on screen.
    await page.evaluate(revealEmbed, undefined).catch(() => undefined);
    return steadyRead(page, async () => {
      const frame = page.locator(EMBED_IFRAME_SELECTOR);
      if ((await frame.count()) > 0) {
        const found = boardFromIframeSrc((await frame.nth(0).getAttribute("src")) ?? "");
        if (found) return found;
      }
      return boardFromHtml(await page.content());
    });
  }

  /**
   * Presses the employment section's "Add another" until there is an entry per saved job. Only over an empty section;
   * a press that brings nothing ends it. Nothing is ever removed.
   */
  async function addEmploymentEntries(page: PageLike, actor: GuardedActor, jobs: number, signal: AbortSignal, log: AutomationLog): Promise<void> {
    const section = async () => (await readFormFields(page, false)).filter((f) => employmentField(f.selector));
    const entries = (fields: RawField[]) => fields.filter((f) => employmentField(f.selector)?.part === "company-name").length;
    let now = await section();
    let have = entries(now);
    if (have === 0 || now.some((f) => f.filled)) return;
    let added = 0;
    while (have < Math.min(jobs, MAX_JOBS) && (await page.evaluate(tagEmploymentAdd, undefined))) {
      signal.throwIfAborted();
      try {
        await actor.clickAddEmployment();
      } catch (e) {
        signal.throwIfAborted();
        if (!(e instanceof ActionError)) throw e;
        break;
      }
      const before = have;
      for (let i = 0; i < 6 && have <= before; i++) {
        await sleep(pollMs);
        now = await section();
        have = entries(now);
      }
      if (have <= before) break;
      added += 1;
    }
    if (added > 0) log("greenhouse.employment_added", { count: added });
  }

  /** On a company page: read it, use its own "Apply" control at most once, and return the Greenhouse embed URL. */
  async function resolveEmbedUrl(page: PageLike, actor: GuardedActor, jobId: string, signal: AbortSignal, log: AutomationLog, hint: EmbedBoard | undefined): Promise<string> {
    await boundedWait(() => page.waitForLoadState("load"), settleLoadMs);
    await boundedWait(() => page.waitForLoadState("networkidle"), settleIdleMs);
    let found = await findBoard(page);
    let via = "document";
    if (!found && hint && /^[a-z0-9_-]+$/i.test(hint.board)) {
      found = hint;
      via = "posting";
    }
    /** Reads until the board shows or the time is up. */
    const waitForBoard = async (ms: number) => {
      const polls = Math.max(1, Math.ceil(ms / pollMs));
      for (let i = 0; i <= polls && !found; i++) {
        signal.throwIfAborted();
        try {
          found = await findBoard(page);
        } catch (e) {
          // The page may still be navigating (Stripe opens its separate apply page): read again next poll.
          signal.throwIfAborted();
          if (!(e instanceof Error)) throw e;
          found = null;
        }
        if (!found) await sleep(pollMs);
      }
    };
    // A late script gets a few seconds before anything is clicked.
    if (!found) await waitForBoard(Math.min(5_000, embedWaitMs));
    if (!found) {
      if (await offersApply(page)) {
        signal.throwIfAborted();
        try {
          await actor.clickApply();
        } catch (e) {
          signal.throwIfAborted();
          log("greenhouse.apply_control_failed", { code: e instanceof ActionError ? e.code : "UNKNOWN" });
        }
        via = "apply";
      }
      await waitForBoard(embedWaitMs);
    }
    if (!found) throw new FormNotFoundError("Couldn't find the Greenhouse form on this company page");
    log("greenhouse.embed_found", { via, eu: found.eu });
    return embedFormUrl(found, jobId);
  }

  return {
    matches: isGreenhouseUrl,
    recheck: async (page) => withValues(page, await readFormFields(page, false)),

    run: (ctx) => {
      const actor = new GuardedActor(ctx.page, { fieldTimeoutMs, optionWaitMs, sleep, stuckGraceMs: opts.stuckGraceMs });
      const targets = async () =>
        (await readFormFields(ctx.page, false)).map((f) => ({ label: f.label, kind: f.kind, eeo: f.eeoSection, multi: f.multi, selector: f.selector, optionSelectors: f.optionSelectors, write: actorWrite(actor, f) }));
      return withFieldFix(withCoverLetter(ctx, sleep, (cover) => withResumeSwap(ctx, sleep, (slot) => steps(ctx, slot, cover))), (request) =>
        fixField(request, {
          sleep,
          read: async () => withValues(ctx.page, await readFormFields(ctx.page, false)),
          targets,
        }),
        (label) => focusField(label, { page: ctx.page, targets }),
      );
    },
  };

  async function* steps({ page, jobUrl, signal, profile, eeo, log: logIn, ai, report, onDescription, learned, prepared, corrected, snapshot, formSeen, boardHint, eyes, timeZone, userEdits }: FillerContext, slot: ResumeSlot, cover: CoverSlot): AsyncGenerator<StepResult> {
    bindReadSignal(page, signal);
      const log: AutomationLog = logIn ?? (() => undefined);
      const actorConfig: ActorConfig = { fieldTimeoutMs, optionWaitMs, sleep, stuckGraceMs: opts.stuckGraceMs, onStuck: () => log("greenhouse.actor_stuck") };
      const actor = new GuardedActor(page, actorConfig);

      // Human handoffs for CAPTCHA / login, repeated (bounded) until the page is clear.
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
        throw new HandoffCapError("Greenhouse page still blocked after repeated human handoffs");
      }

      signal.throwIfAborted();
      await gotoWithRetry(page, jobUrl, { sleep, signal, log });
      await page.waitForLoadState("domcontentloaded");
      // A company page (directly, or because the hosted board redirected there): find the embedded form's own URL first.
      // Sites redirect to their own job path and drop gh_jid on the way: the queued link still has it.
      const jobId = isGreenhouseHost(page.url()) ? null : (ghJobId(page.url()) ?? ghJobId(jobUrl));
      let posting: string | null = null;
      if (jobId !== null) {
        for (let i = 0; i < maxHandoffs && (await challengeShowing(page)); i++) {
          yield { kind: "NEEDS_HUMAN", reason: "CAPTCHA", isResolved: async (p) => !(await challengeShowing(p)) };
        }
        signal.throwIfAborted();
        // The company's own page is the posting: read it before leaving for the bare form.
        if (ai) {
          await boundedWait(() => page.waitForLoadState("load"), settleLoadMs);
          await boundedWait(() => page.waitForLoadState("networkidle"), settleIdleMs);
          posting = await readJobDescription(page, { selectors: GREENHOUSE_DESCRIPTION, bodyFallback: true }, { ats: "greenhouse", signal, log });
          if (posting) await onDescription?.(posting);
        }
        const embedUrl = await resolveEmbedUrl(page, actor, jobId, signal, log, boardHint);
        await gotoWithRetry(page, embedUrl, { sleep, signal, log });
        await page.waitForLoadState("domcontentloaded");
      }
      yield* clearBlockers();

      // Wait for the form; the job page sometimes needs its own "Apply" control used first.
      let applyTried = false;
      const polls = Math.max(1, Math.ceil(formWaitMs / pollMs));
      for (let i = 0; ; i++) {
        signal.throwIfAborted();
        if ((await steadyRead(page, () => page.locator(APPLICATION_FORM_SELECTOR).count())) > 0) break;
        if (!applyTried) {
          applyTried = true;
          if (await offersApply(page)) {
            try {
              await actor.clickApply();
            } catch (e) {
              signal.throwIfAborted();
              log("greenhouse.apply_control_failed", { code: e instanceof ActionError ? e.code : "UNKNOWN" });
            }
          }
        }
        if (i >= polls) throw new FormNotFoundError("Greenhouse application form not found on the page");
        await sleep(pollMs);
      }
      // React hydration / re-render can reset controlled inputs typed too early: let the page settle first. networkidle may
      // never arrive (trackers), so a timeout means "continue"; the verify-and-refill pass below is the safety net.
      const loaded = await boundedWait(() => page.waitForLoadState("load"), settleLoadMs);
      const idle = await boundedWait(() => page.waitForLoadState("networkidle"), settleIdleMs);
      signal.throwIfAborted();
      await sleep(settlePauseMs);
      log("greenhouse.settle", { settled: loaded && idle });
      yield* clearBlockers();
      // A hosted board shows the description above the form. The bare embed page has none, so no whole-page fallback.
      if (ai && jobId === null) {
        posting = await readJobDescription(page, { selectors: GREENHOUSE_DESCRIPTION, bodyFallback: false }, { ats: "greenhouse", signal, log });
        if (posting) await onDescription?.(posting);
      }

      const jobs = profile.answers.history?.work ?? [];
      await addEmploymentEntries(page, actor, jobs.length, signal, log);

      // ---- discovery ----
      // Voluntary self-ID sections are only touched with consented, readable EEO answers; otherwise they stay blank.
      // The one exception: the survey's data-consent box, under its own permission.
      const consent = (f: RawField) => profile.answers.autoDemographicConsent === true && isDemographicConsentLabel(f.label);
      const mayTouch = (f: RawField) => !f.eeoSection || (eeo !== undefined && eeo !== null) || consent(f);
      const fields = (await readFormFields(page, true)).filter(mayTouch);
      log("greenhouse.fields_found", { count: fields.length });
      await formSeen?.(fields);
      if (fields.length === 0) throw new FormNotFoundError("Greenhouse form has no recognizable fields");
      yield { kind: "CONTINUE" };

      // ---- map + fill ----
      const needHuman = new Map<string, RawField>();
      const flagHuman = (f: RawField) => {
        if (f.required) needHuman.set(f.selector, f);
      };
      const filledNow = new Map<string, { field: RawField; result: MappingResult }>();
      const resumeFields: RawField[] = [];
      const coverFields: RawField[] = [];
      // Per-field diagnostics, keyed by selector: label, kind and outcome only, never any value.
      const outcomes = new Map<string, FieldOutcome>();

      /** Fields filled (or being filled) from the user's past answer, by selector -> answer id. */
      const fromPast = new Map<string, string>();
      const pastAnswer = (f: RawField): LearnedHit | null =>
        f.eeoSection ? null : findLearned(f, learned?.answers ?? []);

      /** Fields answered from EEO data: their diagnostics never carry option texts. */
      const eeoFields = new Set<string>();

      /**
       * Combobox EEO answer through the existing combobox actor: each pick in turn (only the first success on a
       * single-select), and the decline pick when a multi-answer matched nothing. Nothing about the picks is logged.
       */
      async function applyEeoPicks(f: RawField, picks: EeoPick[], declineIfNone: EeoPick | null): Promise<void> {
        const pickOne = (p: EeoPick) => actor.pickComboboxOption(f.selector, p.candidates[0] ?? "", [], { alt: p.candidates.slice(1), match: "exact", keepSelected: f.multi });
        let chosen = 0;
        let lastError: ActionError | null = null;
        for (const p of picks) {
          signal.throwIfAborted();
          try {
            await pickOne(p);
            chosen += 1;
            if (!f.multi) break;
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
            lastError = e;
          }
        }
        if (chosen === 0 && declineIfNone) {
          try {
            await pickOne(declineIfNone);
            chosen += 1;
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
            lastError = e;
          }
        }
        if (chosen === 0) throw lastError ?? new ActionError("NO_OPTION");
      }

      /** Several answers for one question: each box of a group, or each value of a multi-select (at least one must take). */
      async function applySeveral(f: RawField, values: string[]): Promise<void> {
        if (f.kind === "checkboxes") {
          for (const value of values) {
            const target = f.optionSelectors?.[(f.options ?? []).indexOf(value)];
            if (!target) throw new ActionError("NO_OPTION");
            await actor.checkBox(target);
          }
          return;
        }
        if (f.kind !== "combobox" || !f.multi) throw new ActionError("REFUSED");
        let chosen = 0;
        let lastError: ActionError | null = null;
        for (const value of values) {
          signal.throwIfAborted();
          try {
            await actor.pickComboboxOption(f.selector, value, [], { match: "contains", keepSelected: true });
            chosen += 1;
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
            lastError = e;
          }
        }
        if (chosen === 0) throw lastError ?? new ActionError("NO_OPTION");
      }

      /** The one path every fill (and the single refill) takes: GuardedActor only. */
      async function applyValue(f: RawField, result: MappingResult): Promise<void> {
        if (result.kind === "EEO_PICKS") {
          await applyEeoPicks(f, result.picks, result.declineIfNone);
          return;
        }
        if (result.kind !== "VALUE") throw new ActionError("REFUSED");
        const v = result.value;
        // A past answer picks exactly the option it names, never a near match.
        if (f.kind === "combobox" && fromPast.has(f.selector)) {
          for (const value of Array.isArray(v) ? v : [v]) {
            if (typeof value !== "string") throw new ActionError("REFUSED");
            await actor.pickComboboxBy(f.selector, value, (texts) => exactOptionIndex(texts, value), f.multi);
          }
          return;
        }
        if (Array.isArray(v)) {
          await applySeveral(f, v);
          return;
        }
        if (v === true && f.kind === "checkbox") {
          await actor.checkBox(f.selector);
          return;
        }
        if (typeof v !== "string") throw new ActionError("REFUSED");
        switch (f.kind) {
          case "text":
          case "textarea":
          case "email":
          case "tel":
          case "url":
            if (result.suggest && result.suggest.length > 0) await actor.fillTextWithSuggestion(f.selector, v, result.suggest);
            else await actor.fillText(f.selector, v, f.kind);
            break;
          case "select": {
            const texts = (await actor.selectOptions(f.selector)) ?? f.options ?? null;
            const at = texts ? chooseSelectOption(f.label, texts, v, result) : null;
            if (texts && at === null) throw new ActionError("NO_OPTION", offeredOptions(texts));
            await actor.selectNative(f.selector, (at === null ? undefined : texts?.[at]) ?? v);
            break;
          }
          case "radio": {
            const idx = (f.options ?? []).indexOf(v);
            const target = idx >= 0 ? f.optionSelectors?.[idx] : undefined;
            if (!target) throw new ActionError("NO_OPTION");
            await actor.checkRadio(target);
            break;
          }
          case "combobox": {
            const { choose, pick } = result;
            if (pick) {
              const choosePick = (texts: string[]) => {
                const i = pickSavedAnswer(pick, texts);
                // The review shows what was actually picked.
                if (i !== null) result.value = texts[i] ?? v;
                return i;
              };
              await actor.pickComboboxBy(f.selector, v, choosePick, f.multi, false);
            } else if (choose) {
              const byChoice = (texts: string[]) => {
                const i = chooseSavedOption(choose, texts, v);
                // The review shows what was actually picked.
                if (i !== null && SHOWS_PICKED.has(choose)) result.value = texts[i] ?? v;
                return i;
              };
              // "Not listed" may only be judged on the whole list, never on what a typed word left of it.
              await actor.pickComboboxBy(f.selector, searchTextFor(choose, v), byChoice, f.multi, choose !== "graduation");
            }
            else {
              const picked = (target: string, option: string) => {
                if (!result.checkIf?.includes(target)) return;
                result.flag = "check";
                result.value = option;
              };
              await actor.pickComboboxOption(f.selector, v, result.hints ?? [], { alt: result.alt, match: result.match, keepSelected: f.multi, picked });
            }
            break;
          }
          default:
            throw new ActionError("REFUSED");
        }
      }

      // Wordings no rule knows: the model may name which rule's question they ask (never the answer).
      const via = await intentLabels(
        ai,
        profile.answers,
        fields.filter((f) => !f.filled && !f.eeoSection && !corrected?.(f) && !employmentField(f.selector) && !isHistoryAddInstruction(f.label)).map((f) => ({ key: f.selector, label: f.label, kind: f.kind, required: f.required, options: f.options, help: f.help })),
        { signal, log },
      );
      const viaIntent = new Set<string>();
      /** Fields the user's correction speaks for: no other route may answer them. */
      const held = new Set<string>();
      /** Already filled when the run looked, with what the rules would have written. */
      const alreadyFilled: Array<{ field: RawField; ruled: MappingResult }> = [];
      /** Follow-up questions: rules only, and only once the answer above meets their condition. */
      const children = new Map<string, ChildState>();

      /** Answered from the saved history or not at all. */
      const historyOnly = (f: RawField) => employmentField(f.selector) !== null || isHistoryAddInstruction(f.label);

      const replayFallback = new Map<string, MappingResult>();
      /** What each field should hold, for the vision help (eyes/) if it will not go in. */
      const wanted = new Map<string, MappingResult>();
      // The disability form's name and date are its signature: left out of everything below, signed at the end or not at all.
      const signatureBoxes = await findDisabilityBoxes(page, fields);
      await eyes?.before(fields.filter((f) => !f.filled && f.kind !== "file").map((f) => f.selector));
      /** A job box already holding something: the whole section is then the user's. */
      const sectionHeld = fields.some((f) => employmentField(f.selector) && f.filled);
      const queue = [...fields];
      const reveal = revealer({
        fields,
        keyOf: (f) => f.selector,
        read: async () => (await readFormFields(page, true)).filter(mayTouch),
        written: () => filledNow.size,
        settle: () => sleep(pollMs),
        add: (fresh) => void queue.push(...fresh),
      });
      for (let next = 0; next < queue.length || (await reveal()); next++) {
        signal.throwIfAborted();
        const f = queue[next]!;
        const index = fields.indexOf(f);
        const labels = fields.map((x) => x.label);
        if (f.filled) {
          outcomes.set(f.selector, { outcome: "ALREADY_FILLED" });
          if (!f.eeoSection && !isEeoLabel(f.label) && f.kind !== "file") {
            alreadyFilled.push({ field: f, ruled: hasKind(f) ? mapField(toDescriptor(f), profile.answers, null) : mapBoxes(f, profile.answers) });
          }
          continue; // never overwrite something already there
        }
        // The employment section is answered from the saved history only: no rule, past answer, replay or model.
        const box = employmentField(f.selector);
        if (box) {
          const job = jobs[box.index];
          const value = job && !sectionHeld && !corrected?.(f) ? employmentAnswer(box.part, job) : null;
          if (value === null) {
            // The current job's end date is meant to stay empty.
            const ended = !(job && box.part.startsWith("end-date") && employmentAnswer("current-role", job));
            outcomes.set(f.selector, { outcome: f.required && ended ? "NEEDS_HUMAN_MAPPER" : "SKIPPED" });
            if (ended) flagHuman(f);
            continue;
          }
          const result: MappingResult = { kind: "VALUE", value };
          try {
            await applyValue(f, result);
            outcomes.set(f.selector, { outcome: "FILLED" });
            filledNow.set(f.selector, { field: f, result });
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
            log("greenhouse.field_degraded", { code: e.code, kind: f.kind, required: f.required });
            outcomes.set(f.selector, degraded(e));
            flagHuman(f);
          }
          continue;
        }
        if (isHistoryAddInstruction(f.label) && !corrected?.(f)) {
          outcomes.set(f.selector, { outcome: f.required ? "NEEDS_HUMAN_MAPPER" : "SKIPPED" });
          flagHuman(f);
          continue;
        }
        if (signatureBoxes.has(f.selector)) {
          outcomes.set(f.selector, { outcome: f.required ? "NEEDS_HUMAN_MAPPER" : "SKIPPED" });
          flagHuman(f);
          continue;
        }
        if (cover.on && !f.eeoSection && isCoverLetterField(f)) {
          coverFields.push(f);
          continue;
        }
        const byRules = (g: RawField): MappingResult =>
          hasKind(g)
            ? mapField({ ...toDescriptor(g), besideSignature: isBesideSignature(labels, index) }, profile.answers, eeo ?? null)
            : mapBoxes(g, profile.answers);
        const child = await followUpState(page, fields, index);
        if (child) children.set(f.selector, child);
        let result = byRules(f);
        if (child) result = gatedResult(child, f, result, profile.answers.referralSource);
        const canonical = child ? undefined : via.get(f.selector);
        if (result.kind === "NEEDS_HUMAN" && canonical) {
          const again = byRules({ ...f, label: canonical });
          if (again.kind === "VALUE") {
            result = again;
            viaIntent.add(f.selector);
          }
        }
        if (f.eeoSection || isEeoLabel(f.label)) eeoFields.add(f.selector);
        const found = f.kind === "file" ? null : (corrected?.(f) ?? null);
        // A corrected answer still waits for a follow-up's condition.
        const fixed = found?.do === "answer" && child && child.gate !== "MET" ? null : found;
        if (found) held.add(f.selector);
        if (fixed && fixed.do !== "answer") {
          outcomes.set(f.selector, { outcome: f.required ? "NEEDS_HUMAN_MAPPER" : "SKIPPED" });
          flagHuman(f);
          continue;
        }
        if (fixed) {
          fromPast.set(f.selector, fixed.hit.id);
          result = { kind: "VALUE", value: fixed.hit.value };
        }
        // What this form held when it was parked beats the rules; the rule answer is the fallback if it will not go in.
        const ruled = result;
        const saved = found || result.kind === "FILE" || f.eeoSection ? null : replayed(child, f.required, prepared?.(f) ?? null, result.kind === "VALUE");
        if (saved && ruled.kind === "VALUE") replayFallback.set(f.selector, ruled);
        if (saved) {
          fromPast.set(f.selector, saved.id);
          result = { kind: "VALUE", value: saved.value };
        } else if (!found && !child && (result.kind === "NEEDS_HUMAN" || result.kind === "SKIP")) {
          const hit = pastAnswer(f);
          if (hit) {
            fromPast.set(f.selector, hit.id);
            result = { kind: "VALUE", value: hit.value };
          }
        }
        if (result.kind === "SKIP") {
          outcomes.set(f.selector, { outcome: "SKIPPED" });
          continue;
        }
        if (result.kind === "NEEDS_HUMAN") {
          outcomes.set(f.selector, { outcome: "NEEDS_HUMAN_MAPPER" });
          flagHuman(f);
          continue;
        }
        if (result.kind === "FILE") {
          resumeFields.push(f);
          continue;
        }
        wanted.set(f.selector, result);
        try {
          await applyValue(f, result);
          outcomes.set(f.selector, { outcome: "FILLED" });
          filledNow.set(f.selector, { field: f, result });
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          replayFallback.delete(f.selector);
          if (saved && ruled.kind === "VALUE") {
            fromPast.delete(f.selector);
            try {
              await applyValue(f, ruled);
              outcomes.set(f.selector, { outcome: "FILLED" });
              filledNow.set(f.selector, { field: f, result: ruled });
              continue;
            } catch (again) {
              signal.throwIfAborted();
              if (!(again instanceof ActionError)) throw again;
            }
          }
          // The saved preference is not on this list: the user's past answer to this question may be.
          const hit = e.code === "NO_OPTION" && !fromPast.has(f.selector) ? pastAnswer(f) : null;
          if (hit) {
            fromPast.set(f.selector, hit.id);
            const retry: MappingResult = { kind: "VALUE", value: hit.value };
            try {
              await applyValue(f, retry);
              outcomes.set(f.selector, { outcome: "FILLED" });
              filledNow.set(f.selector, { field: f, result: retry });
              continue;
            } catch (again) {
              signal.throwIfAborted();
              if (!(again instanceof ActionError)) throw again;
            }
          }
          fromPast.delete(f.selector);
          log("greenhouse.field_degraded", { code: e.code, kind: f.kind, required: f.required });
          outcomes.set(f.selector, eeoFields.has(f.selector) ? { outcome: `DEGRADED:${e.code}` } : degraded(e));
          flagHuman(f);
        }
      }

      // ---- "enter your employment above": only once every saved job really is there ----
      const filledBox = (selector: string) => outcomes.get(selector)?.outcome === "FILLED";
      const historyThere =
        jobs.length > 0 &&
        jobs.every((job, i) =>
          (["company-name", "title", "start-date-month", "start-date-year", "end-date-month", "end-date-year", "current-role"] as const).every((part) => {
            if (employmentAnswer(part, job) === null) return true;
            return filledBox(part === "current-role" ? `#${part}-${i}_1` : `#${part}-${i}`);
          }),
        );
      for (const f of historyThere ? fields : []) {
        if (!isHistoryAddInstruction(f.label) || f.filled || corrected?.(f)) continue;
        signal.throwIfAborted();
        try {
          const options = f.kind === "combobox" ? await actor.listComboboxOptions(f.selector) : (f.options ?? []);
          const choice = historyInstructionChoice(options ?? []);
          if (choice === null) continue;
          const result: MappingResult = { kind: "VALUE", value: choice, flag: "check" };
          await applyValue(f, result);
          outcomes.set(f.selector, { outcome: "FILLED" });
          filledNow.set(f.selector, { field: f, result });
          needHuman.delete(f.selector);
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
        }
      }

      // ---- the saved answer is worded unlike every option ----
      const equivalents: EquivalenceItem[] = fields.flatMap((f): EquivalenceItem[] => {
        const outcome = outcomes.get(f.selector)?.outcome;
        if ((outcome !== "NEEDS_HUMAN_MAPPER" && outcome !== "DEGRADED:NO_OPTION") || historyOnly(f) || eeoFields.has(f.selector) || children.has(f.selector) || held.has(f.selector) || !hasKind(f)) return [];
        if (f.kind !== "select" && f.kind !== "radio" && f.kind !== "combobox") return [];
        const rule = ruleChoice({ ...toDescriptor(f), label: via.get(f.selector) ?? f.label }, profile.answers);
        const past = rule ? null : pastAnswer(f);
        const choice = rule ?? (past && typeof past.value === "string" ? { rule: "past", values: [past.value] } : null);
        if (!choice) return [];
        return [
          {
            key: f.selector,
            choice,
            options: f.options,
            ...(f.kind === "combobox" ? { loadOptions: () => actor.listComboboxOptions(f.selector) } : {}),
            model: past === null,
            apply: async (option) => {
              if (f.kind === "combobox") await actor.pickComboboxBy(f.selector, option, (texts) => exactOptionIndex(texts, option), f.multi);
              else await applyValue(f, { kind: "VALUE", value: option });
              if (past) fromPast.set(f.selector, past.id);
              filledNow.set(f.selector, { field: f, result: { kind: "VALUE", value: option } });
            },
          },
        ];
      });
      const matched = await runEquivalenceStep(ai, equivalents, { signal, log });
      for (const selector of matched.keys()) {
        outcomes.set(selector, { outcome: "FILLED" });
        needHuman.delete(selector);
      }

      // ---- verify and refill ONCE: a value the page wiped after we set it (hydration, controlled inputs) is set again ----
      // Comboboxes cannot be read back through inputValue either, so this read is also what confirms them.
      let latest = new Map<string, RawField>();
      if (filledNow.size > 0) {
        signal.throwIfAborted();
        latest = new Map((await readFormFields(page, false)).map((r) => [r.selector, r]));
        const lost = [...filledNow.values()].filter(({ field }) => latest.get(field.selector)?.filled !== true);
        log("greenhouse.refill", { count: lost.length });
        const markLost = (f: RawField) => {
          log("greenhouse.field_degraded", { code: "NOT_STUCK", kind: f.kind, required: f.required });
          outcomes.set(f.selector, { outcome: "DEGRADED:NOT_STUCK" });
          flagHuman(f);
        };
        const refilled: RawField[] = [];
        for (const { field, result } of lost) {
          signal.throwIfAborted();
          const fallback = replayFallback.get(field.selector);
          if (fallback) fromPast.delete(field.selector);
          try {
            await applyValue(field, fallback ?? result);
            refilled.push(field);
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
            markLost(field);
          }
        }
        if (lost.length > 0) {
          signal.throwIfAborted();
          latest = new Map((await readFormFields(page, false)).map((r) => [r.selector, r]));
          for (const f of refilled) if (latest.get(f.selector)?.filled !== true) markLost(f);
        }
      } else {
        log("greenhouse.refill", { count: 0 });
      }
      yield { kind: "CONTINUE" };

      // ---- resume ----
      for (const f of resumeFields) {
        signal.throwIfAborted();
        slot.use({
          label: f.label,
          inputSelector: f.selector,
          present: async () => (await readFormFields(page, false)).some((r) => r.selector === f.selector && r.kind === "file"),
          upload: (file) => actor.uploadResume(f.selector, file),
          ...(f.group === RESUME_FILE_GROUP ? { restore: actorConfig, group: f.group } : {}),
        });
        if (!profile.resume) {
          outcomes.set(f.selector, { outcome: "RESUME_MISSING" });
          flagHuman(f);
          continue;
        }
        try {
          await actor.uploadResume(f.selector, profile.resume);
          // Verify it stuck. Greenhouse removes the input and keeps its `.file-upload` group showing the file name, so the
          // field counts as uploaded when either the input or its group reads as filled; polled for up to ~5 s.
          let stuck = false;
          for (let i = 0; i < 10 && !stuck; i++) {
            signal.throwIfAborted();
            const after = new Map((await readFormFields(page, false)).map((r) => [r.selector, r]));
            stuck = after.get(f.selector)?.filled === true || (f.group !== undefined && after.get(f.group)?.filled === true);
            if (!stuck) await sleep(500);
          }
          if (!stuck) throw new ActionError("NOT_STUCK");
          outcomes.set(f.selector, { outcome: "RESUME_UPLOADED" });
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          log("greenhouse.field_degraded", { code: e.code, kind: f.kind, required: f.required });
          outcomes.set(f.selector, degraded(e));
          flagHuman(f);
        }
      }

      slot.done();

      // ---- cover letter: only an approved one (cover-letter.ts) ----
      for (const f of coverFields) {
        signal.throwIfAborted();
        const byField = async () => new Map((await readFormFields(page, false)).map((r) => [r.selector, r]));
        const outcome = await cover.handle({
          label: f.label,
          kind: f.kind === "file" ? "file" : "textarea",
          required: f.required,
          present: async () => (await byField()).get(f.selector)?.kind === f.kind,
          write: (letter) => (f.kind === "file" ? actor.uploadResume(f.selector, letter.file) : actor.fillText(f.selector, letter.text, "textarea")),
          filled: async () => {
            const now = await byField();
            return now.get(f.selector)?.filled === true || (f.group !== undefined && now.get(f.group)?.filled === true);
          },
          parked: f.kind === "textarea" ? [prepared?.(f)?.value].flat()[0]?.toString() : undefined,
        });
        outcomes.set(f.selector, { outcome });
        if (outcome === "COVER_MISSING" || outcome === "COVER_FAILED") flagHuman(f);
      }
      cover.done();

      const aiRedo = new Map<string, Redo>();
      const aiUnknown = new Set<string>();
      // ---- AI step: what the rules could not answer (blocked categories are filtered inside runAiStep) ----
      let aiDetail: string | undefined;
      if (ai) {
        const aiEligible = new Set(["NEEDS_HUMAN_MAPPER", "DEGRADED:NO_OPTION"]);
        const optional = fields.filter((f) => !f.filled && !held.has(f.selector) && !historyOnly(f) && optionalForAi(f, outcomes.get(f.selector)?.outcome));
        const candidates = [...needHuman.values(), ...optional].flatMap((f): AiCandidate[] => {
          if (f.required && !aiEligible.has(outcomes.get(f.selector)?.outcome ?? "")) return [];
          if (f.kind !== "text" && f.kind !== "textarea" && f.kind !== "select" && f.kind !== "radio" && f.kind !== "combobox") return [];
          if (historyOnly(f) || eeoFields.has(f.selector) || signatureBoxes.has(f.selector) || children.has(f.selector) || held.has(f.selector)) return [];
          const kind = f.kind;
          const candidate: AiCandidate = {
            question: {
              id: f.selector,
              label: f.label,
              kind,
              required: f.required,
              multi: f.multi === true,
              ...(f.options ? { options: f.options } : {}),
              ...(f.maxLength ? { maxLength: f.maxLength } : {}),
              ...(f.eeoSection ? { eeoSection: true } : {}),
              ...(f.help ? { help: f.help } : {}),
            },
            apply: async (answer) => {
              for (const value of answer) {
                if (kind === "combobox") await actor.pickComboboxOption(f.selector, value, [], { keepSelected: f.multi });
                else await applyValue(f, { kind: "VALUE", value });
              }
            },
          };
          if (kind === "combobox") candidate.loadOptions = () => actor.listComboboxOptions(f.selector);
          return [candidate];
        });
        if (candidates.length > 0) {
          const result = await runAiStep(ai, candidates, {
            signal,
            log,
            posting,
            ...(report ? { report } : {}),
            filled: async (ids) => {
              latest = new Map((await readFormFields(page, false)).map((r) => [r.selector, r]));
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
        }
        yield { kind: "CONTINUE" };
      }

      // ---- self-check: everything written still holds its answer, or it is the user's ----
      const redo = new Map<string, Redo>(aiRedo);
      for (const [key, { field, result }] of filledNow) {
        if (outcomes.get(key)?.outcome !== "FILLED") continue;
        // A suggestion or a ranked pick reads back worded the site's way: only "is it still there" can be checked.
        const exact = result.kind === "VALUE" && !result.suggest && !result.pick && !result.choose;
        redo.set(key, { expected: exact ? expectedOf(result.value) : undefined, write: () => applyValue(field, result) });
      }
      let written: Answer[] = [];
      const unstuck = await finalCheck(redo, {
        keep: (answers) => void (written = answers),
        page,
        signal,
        log,
        eyes,
        read: async () => (await readFormFields(page, false)).map((r) => ({ ...r, key: r.selector })),
      });
      for (const selector of unstuck) {
        const field = fields.find((f) => f.selector === selector);
        if (!field) continue;
        outcomes.set(selector, { outcome: "DEGRADED:NOT_STUCK" });
        flagHuman(field);
      }
      // ---- vision help for a required field that would not go in; the answer is still the rules' ----
      for (const [selector, result] of wanted) {
        const field = fields.find((f) => f.selector === selector);
        if (!field || result.kind !== "VALUE" || typeof result.value !== "string" || eeoFields.has(selector) || field.eeoSection) continue;
        if (!/^DEGRADED:(NO_OPTION|NOT_STUCK|TIMEOUT|APPLY_TIMEOUT)$/.test(outcomes.get(selector)?.outcome ?? "")) continue;
        if (!(await eyes?.rescue({ label: field.label, selector, kind: field.kind, required: field.required, values: [result.value] }))) continue;
        outcomes.set(selector, { outcome: "FILLED" });
        filledNow.set(selector, { field, result });
        needHuman.delete(selector);
      }

      // ---- the disability form's own name and date (domain/disability-signature.ts) ----
      const signed = new Set<string>();
      if (signatureBoxes.size > 0 && maySignDisability(profile.answers, eeo)) {
        const read = async () => new Map((await readFormFields(page, false)).map((r) => [r.selector, r]));
        latest = await read();
        const answered = [...filledNow.values()].some(({ field }) => eeoFields.has(field.selector) && isDisabilityQuestion(field.label, field.options) && !fromPast.has(field.selector) && outcomes.get(field.selector)?.outcome === "FILLED" && latest.get(field.selector)?.filled === true);
        for (const f of answered ? fields : []) {
          const box = signatureBoxes.get(f.selector);
          if (!box || latest.get(f.selector)?.filled !== false) continue;
          const result: MappingResult = { kind: "VALUE", value: disabilitySignatureValue(box, profile.answers, { now: new Date(), timeZone, native: (f.kind as string) === "date" }) };
          try {
            await applyValue(f, result);
            outcomes.set(f.selector, { outcome: "FILLED" });
            filledNow.set(f.selector, { field: f, result });
            signed.add(f.selector);
            needHuman.delete(f.selector);
          } catch (e) {
            signal.throwIfAborted();
            if (!(e instanceof ActionError)) throw e;
            outcomes.set(f.selector, { outcome: `DEGRADED:${e.code}` });
            flagHuman(f);
          }
        }
        if (signed.size > 0) latest = await read();
      }

      /** What the review screen says about one field. */
      function reviewOf(f: RawField, outcome: string): [FillOutcome, FillSource, string | readonly string[] | undefined] {
        if (outcome === "ALREADY_FILLED") return ["FILLED", "page", undefined];
        if (outcome === "RESUME_UPLOADED") return ["FILLED", "profile", profile.resume?.name];
        if (outcome.startsWith("DEGRADED:")) return ["FAILED", "none", undefined];
        const result = filledNow.get(f.selector)?.result;
        if (outcome !== "FILLED" || !result) return [unfilledOutcome(f.required), "none", undefined];
        if (result.kind !== "VALUE") return ["FILLED", "eeo", undefined];
        const v = result.value;
        return ["FILLED", employmentField(f.selector) ? "profile" : fromPast.has(f.selector) ? "past_answer" : ruleSource(f.label), typeof v === "string" || Array.isArray(v) ? v : undefined];
      }

      const onPage = await readPageAnswers(page, signal, alreadyFilled);
      const closest = new Map(equivalents.map((e) => [e.key, e.choice.values[0]]));

      // ---- per-field diagnostics: one event per enumerated field, then a summary ----
      const counts: Record<string, number> = {};
      let listed = 0;
      const listable = (f: RawField, outcome: string) =>
        report !== undefined && f.kind === "combobox" && f.required && !f.eeoSection && !isEeoLabel(f.label) &&
        (outcome === "NEEDS_HUMAN_MAPPER" || outcome === "DEGRADED:NO_OPTION") && ++listed <= 8;
      for (const f of fields) {
        const o = outcomes.get(f.selector) ?? { outcome: "SKIPPED" };
        counts[o.outcome] = (counts[o.outcome] ?? 0) + 1;
        // A list left to the user is offered to them as its own choices: read now, while the form is open.
        const offered = listable(f, o.outcome) ? await actor.listComboboxOptions(f.selector).catch(() => null) : null;
        signal.throwIfAborted();
        const filledResult = filledNow.get(f.selector)?.result;
        if (o.outcome === "FILLED" && filledResult?.kind === "VALUE") for (const category of filledResult.ack ?? []) log("greenhouse.auto_ack", { category });
        log("greenhouse.field", {
          label: labelForLog(f.label),
          kind: f.kind,
          required: f.required,
          filled: latest.get(f.selector)?.filled ?? f.filled,
          outcome: o.outcome,
          ...(o.optionsSeen !== undefined ? { optionsSeen: o.optionsSeen } : {}),
          ...(o.optionsSample !== undefined ? { optionsSample: o.optionsSample } : {}),
        });
        // Structure-only: how the field's menu was (not) located. No option texts, no values.
        // AI answers were reported by the AI step itself.
        if (report && o.outcome !== "AI_ANSWERED" && !o.outcome.startsWith("COVER_")) {
          const [outcome, source, value] = reviewOf(f, o.outcome);
          report(reportEntry({
            ...(signed.has(f.selector) ? { signed: true } : {}),
            ...(offered && offered.length > 0 && offered.length <= REPORT_MAX_OPTIONS && offered.every((t) => t.length <= REPORT_OPTION_MAX) ? { options: offered } : {}),
            label: f.label, help: f.help, kind: f.kind, required: f.required, outcome, source: eeoFields.has(f.selector) || f.eeoSection ? "eeo" : source, value,
            intent: o.outcome === "FILLED" && (viaIntent.has(f.selector) || (matched.has(f.selector) && via.has(f.selector))) && !fromPast.has(f.selector),
            matched: o.outcome === "FILLED" && matched.has(f.selector) ? "equivalence" : undefined,
            flag: o.outcome === "FILLED" && filledResult?.kind === "VALUE" ? filledResult.flag : undefined,
            note: o.outcome === "FILLED" ? undefined : (children.get(f.selector)?.note ?? (aiUnknown.has(f.selector) ? UNKNOWN_ABOUT_YOU : undefined)),
            ...(o.outcome === "ALREADY_FILLED" ? pageReport(onPage.get(f.selector)) : {}),
            ...(o.outcome === "FILLED" ? receiptFrom(viaIntent.has(f.selector) || matched.has(f.selector) ? via.get(f.selector) : undefined, matched.has(f.selector) ? closest.get(f.selector) : undefined) : {}),
          }));
        }
        if (!eeoFields.has(f.selector) && !f.eeoSection) await snapshot?.({ selector: f.selector, label: f.label, kind: f.kind, outcome: o.outcome, required: f.required, list: actor.lists.of(f.selector) });
        if (o.via !== undefined && o.diag !== undefined) log("greenhouse.menu_probe", { label: labelForLog(f.label), via: o.via, ...o.diag, expanded: o.diag.expanded ?? "absent" });
      }
      log("greenhouse.summary", counts);
      for (const [selector, answerId] of fromPast) if (outcomes.get(selector)?.outcome === "FILLED") learned?.used(answerId);
      if (resumeFields.length > 0) yield { kind: "CONTINUE" };

      // ---- unknown / unfillable required fields: one handoff ----
      if (needHuman.size > 0) {
        const selectors = [...needHuman.keys()];
        const groupOf = new Map(fields.flatMap((f) => (f.group ? [[f.selector, f.group] as const] : [])));
        log("greenhouse.needs_human_fields", { count: selectors.length });
        const unknownHandoff: Handoff = {
          kind: "NEEDS_HUMAN",
          reason: "UNKNOWN_FIELD",
          ...(aiDetail ? { detail: aiDetail } : {}),
          // Read-only: every field we could not answer must now hold a value.
          isResolved: async (p) => {
            const now = new Map((await readFormFields(p, false)).map((r) => [r.selector, r]));
            return selectors.every((s) => now.get(s)?.filled === true || (groupOf.get(s) !== undefined && now.get(groupOf.get(s) ?? "")?.filled === true));
          },
        };
        yield unknownHandoff;
      }

      // ---- final review: a human presses Submit. We only watch for the confirmation page. ----
      // No cap here: each turn takes a tap of the user's, and the wait clocks bound it. A finished form is never failed.
      const source: ProofSource = {
        read: async (p) => valuedRead(p, await readFormFields(p, false)),
        answers: () => written,
      };
      const asked = new Set(fields.flatMap((f) => (needHuman.has(f.selector) ? [proofLabel(f.label)] : [])));
      for (;;) {
        signal.throwIfAborted();
        if (await confirmationShown(page)) {
          yield { kind: "SUBMITTED" };
          return;
        }
        const proof = yield* proveBeforeReady({ page, source, signal, log, sleep, edits: userEdits, report, asked });
        // The user was asked about a field and may have sent it themselves meanwhile: look again from the top.
        if (proof.askedUser) continue;
        yield {
          kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", proof, isResolved: confirmationShown, ...(aiDetail ? { detail: aiDetail } : {}),
          submit: { ats: "greenhouse", recheck: async (p) => withValues(p, await readFormFields(p, false)) },
        };
      }
  }
}

export const greenhouseFiller = createGreenhouseFiller();
