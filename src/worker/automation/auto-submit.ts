import type { Db } from "@/db/application-transitions";
import { claimSubmit, countAutoSubmitsToday, getAutoSubmitAttempt, getAutoSubmitSettings, recordSubmitOutcome, releaseSubmitClaim } from "@/db/submissions";
import { evaluateAutoSubmit, gateReasons, onlyTheUserCanFix, type GateInput, type GatePage, type Verification } from "@/domain/auto-submit-gate";
import type { RecheckField } from "@/domain/fill-recheck";
import type { FillReportEntry } from "@/domain/fill-report";
import { newSubmissionKey, type ObjectStorage } from "@/lib/storage";
import type { AiSession } from "../ai/session";
import { withTimeout } from "../abort";
import { AshbySubmitActor } from "./ashby/actions";
import { GenericSubmitActor } from "./generic/actions";
import { GreenhouseSubmitActor, type SubmitControl } from "./greenhouse/actions";
import { challengeShowing, installNameShim, loginWall } from "./greenhouse-filler";
import { LeverSubmitActor } from "./lever/actions";
import type { AutomationLog, PageLike, SubmitTarget } from "./types";
import { verifyForm } from "./verify-form";

/**
 * The ONLY place a Submit button is pressed, and only when the user switched automatic submission on and every gate
 * passes. One press, never repeated. Anything else is a handoff to the user. CAPTCHAs are never touched. Logs carry
 * codes and counts only; screenshots hold personal data and are never logged.
 */

export const MAX_SCREENSHOT_BYTES = 1_500_000;
const CONFIRM_TIMEOUT_MS = 30_000;
const CONFIRM_POLL_MS = 500;
const READ_TIMEOUT_MS = 10_000;
const MESSAGE_MAX = 1500;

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
  const shown = (el: Element): boolean => {
    const style = window.getComputedStyle(el);
    return style.display !== "none" && style.visibility !== "hidden" && el.getClientRects().length > 0;
  };
  return Array.from(document.querySelectorAll('[aria-invalid="true"], [role="alert"], [class*="error" i], [id*="error" i]')).some((el) => {
    if (!shown(el)) return false;
    if (el.getAttribute("aria-invalid") === "true") return true;
    if (el.querySelector("input, select, textarea, button")) return false;
    const text = (el.textContent || "").replace(/\s+/g, " ").trim();
    return text.length > 2 && text.length <= 200;
  });
}

async function validationErrors(page: PageLike): Promise<boolean> {
  await page.evaluate(installNameShim, undefined);
  return (await page.evaluate(hasValidationErrors, undefined)) !== false;
}

async function readPage(d: AutoSubmitDeps): Promise<{ gate: GatePage; fields: RecheckField[] }> {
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

const locate = (ats: SubmitTarget["ats"], page: PageLike): Promise<SubmitControl> => {
  switch (ats) {
    case "greenhouse":
      return new GreenhouseSubmitActor(page).locate();
    case "ashby":
      return new AshbySubmitActor(page).locate();
    case "lever":
      return new LeverSubmitActor(page).locate();
    case "generic":
      return new GenericSubmitActor(page).locate();
  }
};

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
async function awaitConfirmation(d: AutoSubmitDeps): Promise<Confirmation> {
  const sleep = d.sleep ?? realSleep;
  const polls = Math.max(1, Math.ceil((d.confirmTimeoutMs ?? CONFIRM_TIMEOUT_MS) / CONFIRM_POLL_MS));
  let errorPolls = 0;
  for (let i = 0; i < polls; i++) {
    d.signal.throwIfAborted();
    await sleep(CONFIRM_POLL_MS);
    try {
      if (await withTimeout(d.isConfirmed(d.page), READ_TIMEOUT_MS, "confirmation read")) return { confirmed: true };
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
  };
  // The second AI check costs a model call, so it only runs when everything else passes.
  const early = gateReasons(input);
  if (early.length > 0) return notSubmitted(early, true);
  const verification: Verification = await verifyForm(d.ai, d.entries, fields, d.signal);
  const verdict = evaluateAutoSubmit(input, verification);
  if (!verdict.ok) return notSubmitted(verdict.reasons, true);
  d.signal.throwIfAborted();

  // With a confirmation already on screen, a click could not be told from nothing happening.
  if (await withTimeout(d.isConfirmed(d.page), READ_TIMEOUT_MS, "confirmation read")) return notSubmitted(["The page already reads like a confirmation"]);
  let control: SubmitControl;
  try {
    control = await locate(d.target.ats, d.page);
  } catch (e) {
    d.signal.throwIfAborted();
    d.log("auto_submit.no_button", { errName: errName(e) });
    return notSubmitted(["Couldn't find exactly one Submit button"]);
  }

  const before = await captureScreenshot(d.page);
  if (!before) return notSubmitted(["Couldn't save a screenshot of the filled form"]);
  const beforeKey = newSubmissionKey(d.userId, d.applicationId, d.attempt, "before");
  await d.storage.put(beforeKey, before);
  d.signal.throwIfAborted();

  const labels = d.entries.filter((e) => e.outcome !== "SKIPPED").map((e) => e.label);
  // Committed BEFORE the click: from here on this application is never submitted or re-queued automatically again.
  const claim = await claimSubmit(d.db, { userId: d.userId, applicationId: d.applicationId, attempt: d.attempt, beforeKey, gate: { reasons: [], labels } });
  if (!claim.ok) {
    if (claim.why !== "already") await d.storage.delete(beforeKey);
    return claim.why === "off"
      ? { kind: "OFF" }
      : notSubmitted([claim.why === "cap" ? "Today's limit of automatic submissions is reached" : "This run can no longer submit"]);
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
  d.log("auto_submit.pressed", { ats: d.target.ats });

  const result = await awaitConfirmation(d);
  if (!result.confirmed) {
    const reason = pressFailed ? "pressing Submit failed" : result.reason;
    d.log("auto_submit.unconfirmed", { reason });
    await recordSubmitOutcome(d.db, d.userId, claim.id, { confirmed: false, gate: { reasons: [reason], labels } });
    return needsYou(reason);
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
  return { kind: "SUBMITTED" };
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
