import { installDom, type DomWindow } from "./generic/dom";
import { securityCodeShowing } from "./security-code";
import { SECURITY_CODE_MESSAGE } from "@/domain/security-code";
import type { Db } from "@/db/application-transitions";
import { claimSubmit, countAutoSubmitsToday, getAutoSubmitAttempt, getAutoSubmitSettings, recordSubmitOutcome, releaseSubmitClaim } from "@/db/submissions";
import { isSubmitLocked } from "@/db/submit-lock";
import { SUBMIT_LOCKED } from "@/domain/submit-lock";
import { evaluateAutoSubmit, formReasons, gateReasons, isForbiddenSubmitSite, onlyTheUserCanFix, type GateInput, type GatePage, type Verification } from "@/domain/auto-submit-gate";
import type { RecheckField } from "@/domain/fill-recheck";
import type { FillReportEntry } from "@/domain/fill-report";
import { NO_BUTTON_REASONS, type NoButtonWhy } from "@/domain/submit-button";
import { newSubmissionKey, type ObjectStorage } from "@/lib/storage";
import type { AiSession } from "../ai/session";
import { withTimeout } from "../abort";
import { challengeShowing, installNameShim, loginWall } from "./greenhouse-filler";
import {
  AshbySubmitActor, GenericSubmitActor, GreenhouseSubmitActor, LeverSubmitActor, NoSubmitButtonError, type LocateOptions, type SubmitControl,
} from "./submit-actors";
import type { AutomationLog, PageLike, SubmitTarget } from "./types";
import { verifyForm } from "./verify-form";
import { steadyRead } from "./steady-read";

/**
 * The ONLY place a Submit button is pressed: when the user switched automatic submission on and every gate passes, or
 * when the user tapped "Submit" on the ready page (`userSubmit`). One press, never repeated. Anything else is a handoff to the user. CAPTCHAs are never touched. Logs carry
 * codes and counts only; screenshots hold personal data and are never logged.
 */

export const MAX_SCREENSHOT_BYTES = 1_500_000;
const CONFIRM_TIMEOUT_MS = 30_000;
const CONFIRM_POLL_MS = 500;
const READ_TIMEOUT_MS = 10_000;
const MESSAGE_MAX = 1500;
/** How long a Submit button that is missing or greyed out is waited for. */
const BUTTON_WAIT_MS = 5_000;

export interface AutoSubmitDeps {
  db: Db;
  storage: ObjectStorage;
  userId: string;
  applicationId: string;
  attempt: number;
  company: string;
  jobUrl: string;
  page: PageLike;
  target: SubmitTarget;
  /** The adapter's read-only "a confirmation is on screen". */
  isConfirmed: (page: PageLike) => Promise<boolean>;
  entries: readonly FillReportEntry[];
  ai: AiSession | undefined;
  eeoConsented: boolean;
  humanTouched: boolean;
  /** A replayed prepared application that must be looked at first. */
  preparedHold?: boolean;
  /** The form holds an automatically tailored resume the user should read first. */
  unreadResume?: boolean;
  /** A current proof of the page with everything proven (domain/proof.ts). */
  proven: boolean;
  signal: AbortSignal;
  log: AutomationLog;
  /** Called just before the click, and again if the site confirms: the run must know both even if it is then aborted. */
  onPressed: () => void;
  onConfirmed: () => void;
  confirmTimeoutMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

export type AutoSubmitResult =
  | { kind: "OFF" }
  | { kind: "SUBMITTED" }
  /** Hand the page to the user, with this note. `parkable`: every reason is the user's to deal with. */
  | { kind: "HANDOFF"; message: string; reasons: string[]; parkable: boolean };

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const errName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

/** In-page, read-only: is a validation error on screen? Self-contained. */
export function hasValidationErrors(): boolean {
  const dom = (window as DomWindow).__applyosDom;
  const shown = (el: Element): boolean => {
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
  };
  const query = '[aria-invalid="true"], [role="alert"], [class*="error" i], [id*="error" i]';
  return (dom ? dom.all(query) : Array.from(document.querySelectorAll(query))).some((el) => {
    if (!shown(el)) return false;
    if (el.getAttribute("aria-invalid") === "true") return true;
    if (dom ? dom.first("input, select, textarea, button", el) : el.querySelector("input, select, textarea, button")) return false;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    return text.length > 2 && text.length <= 200;
  });
}

/** For the "not submitted yet" note: true only when the page positively shows an error. */
export async function showsErrors(page: PageLike): Promise<boolean> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    await page.evaluate(installDom, undefined);
    return (await page.evaluate(hasValidationErrors, undefined)) === true;
  });
}

async function validationErrors(page: PageLike): Promise<boolean> {
  return steadyRead(page, async () => {
    await page.evaluate(installNameShim, undefined);
    await page.evaluate(installDom, undefined);
    return (await page.evaluate(hasValidationErrors, undefined)) !== false;
  });
}

async function readPage(d: Pick<AutoSubmitDeps, "page" | "target" | "signal" | "log">): Promise<{ gate: GatePage; fields: RecheckField[] }> {
  const read = async <T>(work: () => Promise<T>, fallback: T): Promise<T> => {
    try {
      return await withTimeout(work(), READ_TIMEOUT_MS, "auto-submit page read");
    } catch (e) {
      d.signal.throwIfAborted();
      d.log("auto_submit.read_failed", { errName: errName(e) });
      return fallback;
    }
  };
  // Each falls back to the blocking answer.
  const fields = await read<RecheckField[] | null>(() => d.target.recheck(d.page), null);
  return {
    fields: fields ?? [],
    gate: {
      captcha: await read(() => challengeShowing(d.page), true),
      loginWall: await read(() => loginWall(d.page), true),
      validationErrors: await read(() => validationErrors(d.page), true),
      fields,
      expectFields: d.target.ats !== "generic",
    },
  };
}

/** A full-page JPEG, stepping down in quality (then to the visible part) to stay under the size limit. */
export async function captureScreenshot(page: PageLike): Promise<Buffer | null> {
  if (!page.screenshot) return null;
  for (const [quality, fullPage] of [[60, true], [35, true], [50, false]] as const) {
    try {
      const shot = await page.screenshot({ type: "jpeg", quality, fullPage });
      if (shot.length <= MAX_SCREENSHOT_BYTES) return shot;
    } catch {
      // Never the error itself: it can quote the page.
    }
  }
  return null;
}

const locate = (ats: SubmitTarget["ats"], page: PageLike, options: LocateOptions): Promise<SubmitControl> => {
  switch (ats) {
    case "greenhouse":
      return new GreenhouseSubmitActor(page).locate(options);
    case "ashby":
      return new AshbySubmitActor(page).locate(options);
    case "lever":
      return new LeverSubmitActor(page).locate(options);
    case "generic":
      return new GenericSubmitActor(page).locate(options);
  }
};

const logNoButton = (log: AutomationLog, ats: SubmitTarget["ats"], e: NoSubmitButtonError) =>
  log("auto_submit.no_button", { ats, code: e.why, matches: e.matches, disabled: e.disabled, texts: e.texts.join(" | ") });

/**
 * Read-only, for the handoff: why there is no single button to press; null when there is one, or the page could not be
 * read (the press looks again and refuses then). Never fails the run.
 */
export async function checkSubmitButton(d: {
  page: PageLike; ats: SubmitTarget["ats"]; signal: AbortSignal; log: AutomationLog; sleep?: (ms: number) => Promise<void>;
}): Promise<NoButtonWhy | null> {
  try {
    const options = { waitMs: BUTTON_WAIT_MS, signal: d.signal, tag: false, ...(d.sleep ? { sleep: d.sleep } : {}) };
    await withTimeout(locate(d.ats, d.page, options), BUTTON_WAIT_MS + READ_TIMEOUT_MS, "submit button check");
    return null;
  } catch (e) {
    d.signal.throwIfAborted();
    if (!(e instanceof NoSubmitButtonError)) return null;
    logNoButton(d.log, d.ats, e);
    return e.why;
  }
}

const notSubmitted = (reasons: readonly string[], fromGate = false): AutoSubmitResult => ({
  kind: "HANDOFF",
  message: `Not submitted automatically: ${reasons.join("; ")}.`.slice(0, MESSAGE_MAX),
  reasons: [...reasons],
  parkable: fromGate && onlyTheUserCanFix(reasons),
});

const needsYou = (reason: string): AutoSubmitResult => ({
  kind: "HANDOFF",
  message: `Tried to submit automatically but the site needs you: ${reason}. It may already have gone through, so check your email before pressing Submit.`,
  reasons: [reason],
  parkable: false,
});

type Confirmation = { confirmed: true } | { confirmed: false; reason: string };

/** Waits for the adapter's confirmation. Only reads: nothing is ever clicked here. */
async function awaitConfirmation(d: Pick<AutoSubmitDeps, "page" | "target" | "isConfirmed" | "signal" | "confirmTimeoutMs" | "sleep">): Promise<Confirmation> {
  const sleep = d.sleep ?? realSleep;
  const polls = Math.max(1, Math.ceil((d.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS) / CONFIRM_POLL_MS));
  let errorPolls = 0;
  for (let i = 0; i < polls; i++) {
    d.signal.throwIfAborted();
    await sleep(CONFIRM_POLL_MS);
    try {
      if (await withTimeout(d.isConfirmed(d.page), READ_TIMEOUT_MS, "confirmation read")) return { confirmed: true };
      // Greenhouse asks for the code it emailed: nothing more will happen until the user types it.
      if (await withTimeout(securityCodeShowing(d.page, d.target.ats), READ_TIMEOUT_MS, "security code read")) return { confirmed: false, reason: SECURITY_CODE_MESSAGE };
      if (await withTimeout(challengeShowing(d.page), READ_TIMEOUT_MS, "captcha read")) return { confirmed: false, reason: "it showed a CAPTCHA" };
      errorPolls = (await withTimeout(validationErrors(d.page), READ_TIMEOUT_MS, "error read")) ? errorPolls + 1 : 0;
      // Shown for a few seconds running, so a message that flashes while sending does not end the wait.
      if (errorPolls >= 6) return { confirmed: false, reason: "the form showed errors" };
    } catch {
      // The page is navigating: read it again.
      d.signal.throwIfAborted();
    }
  }
  return { confirmed: false, reason: "no confirmation appeared" };
}

async function attempt(d: AutoSubmitDeps): Promise<AutoSubmitResult> {
  const settings = await getAutoSubmitSettings(d.db, d.userId);
  if (!settings.enabled) return { kind: "OFF" };
  // Locked for a test round: the ordinary handoff, before a model call is spent.
  if (await isSubmitLocked(d.db, d.userId)) return { kind: "OFF" };

  const { gate: pageState, fields } = await readPage(d);
  const input: GateInput = {
    settings,
    entries: d.entries,
    page: pageState,
    company: d.company,
    urls: [d.jobUrl, d.page.url()],
    submittedToday: await countAutoSubmitsToday(d.db, d.userId),
    humanTouched: d.humanTouched,
    alreadyPressed: (await getAutoSubmitAttempt(d.db, d.applicationId)) !== null,
    eeoConsented: d.eeoConsented,
    ...(d.preparedHold ? { preparedHold: true } : {}),
    ...(d.unreadResume ? { unreadResume: true } : {}),
    proven: d.proven,
  };
  // The second AI check costs a model call, so it only runs when everything else passes.
  const early = gateReasons(input);
  if (early.length > 0) return notSubmitted(early, true);
  const verification: Verification = await verifyForm(d.ai, d.entries, fields, d.signal);
  const verdict = evaluateAutoSubmit(input, verification);
  if (!verdict.ok) return notSubmitted(verdict.reasons, true);
  d.signal.throwIfAborted();

  const labels = d.entries.filter((e) => e.outcome !== "SKIPPED").map((e) => e.label);
  const press = await pressSubmitOnce(d, labels);
  switch (press.kind) {
    case "CONFIRMED":
      return { kind: "SUBMITTED" };
    case "UNCONFIRMED":
      if (press.reason === SECURITY_CODE_MESSAGE) return { kind: "HANDOFF", message: SECURITY_CODE_MESSAGE, reasons: [SECURITY_CODE_MESSAGE], parkable: false };
      return needsYou(press.reason);
    case "BLOCKED":
      return notSubmitted([press.reason]);
    case "REFUSED":
      return press.why === "off" || press.why === "locked"
        ? { kind: "OFF" }
        : notSubmitted([press.why === "cap" ? "Today's limit of automatic submissions is reached" : "This run can no longer submit"]);
  }
}

type PressDeps = Pick<
  AutoSubmitDeps,
  | "db" | "storage" | "userId" | "applicationId" | "attempt" | "page" | "target" | "isConfirmed" | "signal" | "log"
  | "onPressed" | "onConfirmed" | "confirmTimeoutMs" | "sleep"
>;

type Press =
  | { kind: "CONFIRMED" }
  /** Clicked (or tried to) and the site did not confirm: it may have gone through. */
  | { kind: "UNCONFIRMED"; reason: string; claimId: string }
  /** Stopped before anything was claimed or clicked. */
  | { kind: "BLOCKED"; reason: string }
  | { kind: "REFUSED"; why: "locked" | "off" | "gone" | "cap" | "already" };

/** The one click: find the button, photograph the form, claim, press once, wait for the site to confirm. */
async function pressSubmitOnce(d: PressDeps, labels: string[], source?: "USER"): Promise<Press> {
  const blocked = (reason: string): Press => ({ kind: "BLOCKED", reason });
  // With a confirmation already on screen, a click could not be told from nothing happening.
  if (await withTimeout(d.isConfirmed(d.page), READ_TIMEOUT_MS, "confirmation read")) return blocked("The page already reads like a confirmation");
  let control: SubmitControl;
  try {
    control = await locate(d.target.ats, d.page, { waitMs: BUTTON_WAIT_MS, signal: d.signal, ...(d.sleep ? { sleep: d.sleep } : {}) });
  } catch (e) {
    d.signal.throwIfAborted();
    if (e instanceof NoSubmitButtonError) {
      logNoButton(d.log, d.target.ats, e);
      return blocked(NO_BUTTON_REASONS[e.why]);
    }
    d.log("auto_submit.no_button", { ats: d.target.ats, errName: errName(e) });
    return blocked(NO_BUTTON_REASONS.none);
  }

  const before = await captureScreenshot(d.page);
  if (!before) return blocked("Couldn't save a screenshot of the filled form");
  const beforeKey = newSubmissionKey(d.userId, d.applicationId, d.attempt, "before");
  await d.storage.put(beforeKey, before);
  d.signal.throwIfAborted();

  // Committed BEFORE the click: from here on this application is never submitted or re-queued automatically again.
  const claim = await claimSubmit(d.db, {
    userId: d.userId, applicationId: d.applicationId, attempt: d.attempt, beforeKey, gate: { reasons: [], labels }, ...(source ? { source } : {}),
  });
  if (!claim.ok) {
    if (claim.why !== "already") await d.storage.delete(beforeKey);
    return { kind: "REFUSED", why: claim.why };
  }
  if (d.signal.aborted) {
    await releaseSubmitClaim(d.db, d.userId, claim.id);
    d.signal.throwIfAborted();
  }

  d.onPressed();
  let pressFailed = false;
  try {
    await control.press();
  } catch (e) {
    // A failed click may still have landed: watch for the confirmation anyway, never click again.
    pressFailed = true;
    d.log("auto_submit.press_failed", { errName: errName(e) });
  }
  d.log("auto_submit.pressed", { ats: d.target.ats, ...(source ? { source } : {}) });

  const result = await awaitConfirmation(d);
  if (!result.confirmed) {
    const reason = pressFailed ? "pressing Submit failed" : result.reason;
    d.log("auto_submit.unconfirmed", { reason });
    await recordSubmitOutcome(d.db, d.userId, claim.id, { confirmed: false, gate: { reasons: [reason], labels } });
    return { kind: "UNCONFIRMED", reason, claimId: claim.id };
  }
  d.onConfirmed();
  // Recorded first: the screenshot is extra, the fact that it was submitted is not.
  await recordSubmitOutcome(d.db, d.userId, claim.id, { confirmed: true, afterKey: null });
  try {
    const after = await captureScreenshot(d.page);
    if (after) {
      const afterKey = newSubmissionKey(d.userId, d.applicationId, d.attempt, "after");
      await d.storage.put(afterKey, after);
      await recordSubmitOutcome(d.db, d.userId, claim.id, { confirmed: true, afterKey });
    }
  } catch (e) {
    d.log("auto_submit.screenshot_failed", { errName: errName(e) });
  }
  d.log("auto_submit.confirmed", { ats: d.target.ats });
  return { kind: "CONFIRMED" };
}

export type UserSubmitDeps = PressDeps & {
  company: string;
  jobUrl: string;
  entries: readonly FillReportEntry[];
  /** A current proof of the page with everything proven (domain/proof.ts). */
  proven: boolean;
};

export const NOT_PROVEN_REASON = "The form couldn't be double-checked. Look it over and press Submit on the page";

export type UserSubmitResult =
  | { kind: "SUBMITTED" }
  | { kind: "UNCONFIRMED"; reason: string; claimId: string }
  | { kind: "BLOCKED"; reasons: string[] };

export const ALREADY_PRESSED_REASON = "Submit was already pressed once. Check your email before pressing it again";

/**
 * The user's own "Submit" tap (SUBMIT_NOW). No setting, cap or AI check: they asked for it. The form is read again and
 * must have nothing required left, no CAPTCHA, sign-in or error; then the same actors, claim and single click.
 */
export async function userSubmit(d: UserSubmitDeps): Promise<UserSubmitResult> {
  let pressed: boolean = false;
  let claimId = "";
  const blocked = (reasons: string[]): UserSubmitResult => ({ kind: "BLOCKED", reasons });
  try {
    if (await isSubmitLocked(d.db, d.userId)) return blocked([SUBMIT_LOCKED]);
    // The site wants its emailed code: the user's to type and to press, whatever else is true.
    if (await securityCodeShowing(d.page, d.target.ats)) return blocked([SECURITY_CODE_MESSAGE]);
    if ((await getAutoSubmitAttempt(d.db, d.applicationId)) !== null) return blocked([ALREADY_PRESSED_REASON]);
    if (isForbiddenSubmitSite([d.jobUrl, d.page.url()])) return blocked(["LinkedIn and Indeed are never submitted by ApplyOS"]);
    const { gate } = await readPage(d);
    const reasons = formReasons(d.entries, gate);
    if (reasons.length > 0) return blocked(reasons);
    if (!d.proven) return blocked([NOT_PROVEN_REASON]);
    d.signal.throwIfAborted();
    const labels = d.entries.filter((e) => e.outcome !== "SKIPPED").map((e) => e.label);
    const press = await pressSubmitOnce({ ...d, onPressed: () => { pressed = true; d.onPressed(); } }, labels, "USER");
    switch (press.kind) {
      case "CONFIRMED":
        return { kind: "SUBMITTED" };
      case "UNCONFIRMED":
        claimId = press.claimId;
        return { kind: "UNCONFIRMED", reason: press.reason, claimId };
      case "BLOCKED":
        return blocked([press.reason]);
      case "REFUSED":
        return blocked([press.why === "locked" ? SUBMIT_LOCKED : press.why === "already" ? ALREADY_PRESSED_REASON : "This run can no longer submit"]);
    }
  } catch (e) {
    d.signal.throwIfAborted();
    d.log("auto_submit.failed", { errName: errName(e) });
    return pressed
      ? { kind: "UNCONFIRMED", reason: "something went wrong after pressing Submit", claimId }
      : blocked(["Something went wrong while checking the application"]);
  }
}

/** Never fails the run: an unexpected error becomes a handoff. Only an abort is passed on. */
export async function autoSubmit(d: AutoSubmitDeps): Promise<AutoSubmitResult> {
  let pressed = false;
  try {
    return await attempt({ ...d, onPressed: () => { pressed = true; d.onPressed(); } });
  } catch (e) {
    d.signal.throwIfAborted();
    d.log("auto_submit.failed", { errName: errName(e) });
    return pressed ? needsYou("something went wrong after pressing Submit") : notSubmitted(["Something went wrong while checking the application"]);
  }
}
