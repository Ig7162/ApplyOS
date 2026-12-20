import { mapField, type FieldDescriptor, type MappingResult } from "@/domain/form-field-mapping";
import { detectCaptcha } from "./detect";
import { ActionError, GuardedActor } from "./greenhouse/actions";
import {
  APPLICATION_FORM_SELECTOR,
  enumerateFormFields,
  rawFieldsSchema,
  tagApplyControl,
  visibleChallenge,
  type RawField,
} from "./greenhouse/enumerate";
import type { AutomationLog, FormFiller, PageLike, StepResult } from "./types";

/**
 * Greenhouse hosted boards only (job-boards / boards, US and EU). Embedded forms on a company domain (gh_jid) are not
 * supported: matches() is false for them so they never reach this adapter.
 *
 * HARD RULES (see CLAUDE.md "Form filling"): this adapter never submits. It fills what the profile can answer, hands
 * unknown required fields and the CAPTCHA to a human, and always ends at a FINAL_REVIEW handoff. The only page actions
 * are in GuardedActor.
 */

const HOSTS = new Set(["job-boards.greenhouse.io", "boards.greenhouse.io", "job-boards.eu.greenhouse.io", "boards.eu.greenhouse.io"]);

export function isGreenhouseUrl(url: string): boolean {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && HOSTS.has(u.hostname.toLowerCase());
}

export interface GreenhouseOptions {
  /** How long to wait for the form to appear (default 15s). */
  formWaitMs?: number;
  pollMs?: number;
  /** Budget for each single field action (default 8s). */
  fieldTimeoutMs?: number;
  optionWaitMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Cap on repeated handoffs of the same kind, so nothing can loop forever. */
  maxHandoffs?: number;
}

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** esbuild/tsx "keepNames" wraps inner functions in __name(); the page has no such helper. Idempotent, DOM untouched. */
function installNameShim(): void {
  const g = globalThis as { __name?: (f: unknown) => unknown };
  if (typeof g.__name !== "function") g.__name = (f: unknown) => f;
}

export async function readFormFields(page: PageLike, tag: boolean): Promise<RawField[]> {
  await page.evaluate(installNameShim, undefined);
  const raw = await page.evaluate(enumerateFormFields, { tag });
  const parsed = rawFieldsSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Greenhouse form enumeration returned an unexpected shape");
  return parsed.data;
}

async function challengeShowing(page: PageLike): Promise<boolean> {
  // detectCaptcha also matches Greenhouse's invisible reCAPTCHA badge frame, which is always present, so a hit only
  // counts when a challenge is actually visible or the page says so.
  if (!(await detectCaptcha(page))) return false;
  if ((await page.locator("[data-applyos-captcha]").count()) > 0) return true;
  if ((await page.content()).toLowerCase().includes("verify you are human")) return true;
  await page.evaluate(installNameShim, undefined);
  return page.evaluate(visibleChallenge, undefined);
}

async function loginWall(page: PageLike): Promise<boolean> {
  if (/\/(login|sign_in|users\/sign_in)(\/|\?|$)/.test(new URL(page.url()).pathname)) return true;
  return (await page.locator('input[type="password"]').count()) > 0;
}

/** Read-only: a Greenhouse confirmation is on screen. */
export async function confirmationShown(page: PageLike): Promise<boolean> {
  if (page.url().includes("/confirmation")) return true;
  const html = (await page.content()).toLowerCase();
  return html.includes("thank you for applying") || html.includes("application has been submitted");
}

type Handoff = Extract<StepResult, { kind: "NEEDS_HUMAN" }>;

function toDescriptor(f: RawField): FieldDescriptor {
  return { key: f.selector, label: f.label, kind: f.kind, required: f.required, ...(f.options ? { options: f.options } : {}) };
}

export function createGreenhouseFiller(opts: GreenhouseOptions = {}): FormFiller {
  const formWaitMs = opts.formWaitMs ?? 15_000;
  const pollMs = opts.pollMs ?? 500;
  const sleep = opts.sleep ?? realSleep;
  const maxHandoffs = opts.maxHandoffs ?? 5;
  const fieldTimeoutMs = opts.fieldTimeoutMs ?? 8_000;
  const optionWaitMs = opts.optionWaitMs ?? 2_000;

  return {
    matches: isGreenhouseUrl,

    async *run({ page, jobUrl, signal, profile, log: logIn }): AsyncGenerator<StepResult> {
      const log: AutomationLog = logIn ?? (() => undefined);
      const actor = new GuardedActor(page, { fieldTimeoutMs, optionWaitMs, sleep });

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
        throw new Error("Greenhouse page still blocked after repeated human handoffs");
      }

      signal.throwIfAborted();
      await page.goto(jobUrl);
      await page.waitForLoadState("domcontentloaded");
      yield* clearBlockers();

      // Wait for the form; the job page sometimes needs its own "Apply" control used first.
      let applyTried = false;
      const polls = Math.max(1, Math.ceil(formWaitMs / pollMs));
      for (let i = 0; ; i++) {
        signal.throwIfAborted();
        if ((await page.locator(APPLICATION_FORM_SELECTOR).count()) > 0) break;
        if (!applyTried) {
          applyTried = true;
          await page.evaluate(installNameShim, undefined);
          if (await page.evaluate(tagApplyControl, undefined)) {
            try {
              await actor.clickApply();
            } catch (e) {
              signal.throwIfAborted();
              log("greenhouse.apply_control_failed", { code: e instanceof ActionError ? e.code : "UNKNOWN" });
            }
          }
        }
        if (i >= polls) throw new Error("Greenhouse application form not found on the page");
        await sleep(pollMs);
      }
      yield* clearBlockers();

      // ---- discovery ----
      const fields = (await readFormFields(page, true)).filter((f) => !f.eeoSection);
      log("greenhouse.fields_found", { count: fields.length });
      if (fields.length === 0) throw new Error("Greenhouse form has no recognizable fields");
      yield { kind: "CONTINUE" };

      // ---- map + fill ----
      const needHuman = new Map<string, RawField>();
      const flagHuman = (f: RawField) => {
        if (f.required) needHuman.set(f.selector, f);
      };
      const comboboxesToVerify: RawField[] = [];
      const resumeFields: RawField[] = [];

      for (const f of fields) {
        signal.throwIfAborted();
        if (f.filled) continue; // never overwrite something already there
        const result: MappingResult = mapField(toDescriptor(f), profile.answers);
        if (result.kind === "SKIP") continue;
        if (result.kind === "NEEDS_HUMAN") {
          flagHuman(f);
          continue;
        }
        if (result.kind === "FILE") {
          resumeFields.push(f);
          continue;
        }
        try {
          const v = result.value;
          if (typeof v !== "string") throw new ActionError("REFUSED");
          switch (f.kind) {
            case "text":
            case "textarea":
            case "email":
            case "tel":
            case "url":
              await actor.fillText(f.selector, v, f.kind);
              break;
            case "select":
              await actor.selectNative(f.selector, v);
              break;
            case "radio": {
              const idx = (f.options ?? []).indexOf(v);
              const target = idx >= 0 ? f.optionSelectors?.[idx] : undefined;
              if (!target) throw new ActionError("NO_OPTION");
              await actor.checkRadio(target);
              break;
            }
            case "combobox":
              await actor.pickComboboxOption(f.selector, v, result.hints ?? []);
              comboboxesToVerify.push(f);
              break;
            default:
              throw new ActionError("REFUSED");
          }
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          log("greenhouse.field_degraded", { code: e.code, kind: f.kind, required: f.required });
          flagHuman(f);
        }
      }

      // Comboboxes cannot be read back through inputValue: confirm the chosen value is displayed.
      if (comboboxesToVerify.length > 0) {
        signal.throwIfAborted();
        const after = new Map((await readFormFields(page, false)).map((r) => [r.selector, r]));
        for (const f of comboboxesToVerify) {
          if (after.get(f.selector)?.filled !== true) {
            log("greenhouse.field_degraded", { code: "NOT_STUCK", kind: f.kind, required: f.required });
            flagHuman(f);
          }
        }
      }
      yield { kind: "CONTINUE" };

      // ---- resume ----
      for (const f of resumeFields) {
        signal.throwIfAborted();
        if (!profile.resume) {
          flagHuman(f);
          continue;
        }
        try {
          await actor.uploadResume(f.selector, profile.resume);
        } catch (e) {
          signal.throwIfAborted();
          if (!(e instanceof ActionError)) throw e;
          log("greenhouse.field_degraded", { code: e.code, kind: f.kind, required: f.required });
          flagHuman(f);
        }
      }
      if (resumeFields.length > 0) yield { kind: "CONTINUE" };

      // ---- unknown / unfillable required fields: one handoff ----
      if (needHuman.size > 0) {
        const selectors = [...needHuman.keys()];
        log("greenhouse.needs_human_fields", { count: selectors.length });
        const unknownHandoff: Handoff = {
          kind: "NEEDS_HUMAN",
          reason: "UNKNOWN_FIELD",
          // Read-only: every field we could not answer must now hold a value.
          isResolved: async (p) => {
            const now = new Map((await readFormFields(p, false)).map((r) => [r.selector, r]));
            return selectors.every((s) => now.get(s)?.filled === true);
          },
        };
        yield unknownHandoff;
      }

      // ---- final review: a human presses Submit. We only watch for the confirmation page. ----
      for (let i = 0; i < maxHandoffs; i++) {
        signal.throwIfAborted();
        if (await confirmationShown(page)) {
          yield { kind: "SUBMITTED" };
          return;
        }
        yield { kind: "NEEDS_HUMAN", reason: "FINAL_REVIEW", isResolved: confirmationShown };
      }
      throw new Error("Greenhouse application was not submitted after repeated final-review handoffs");
    },
  };
}

export const greenhouseFiller = createGreenhouseFiller();
