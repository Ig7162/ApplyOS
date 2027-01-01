/** Why an application stopped, in the words the lists show. Pure, client safe. */
import { isGreyedButton, isNoticeGate, isPrivacyGateNotes, isSiteBlockedNotes, NOTICE_GATE_PREFIX, noticeGateNote, PRIVACY_GATE_MESSAGE } from "./block-page";
import { endingOf, ENDING_TITLES, FINISHING } from "./ending";
import type { HumanReason } from "./application-transition";
import { isSecurityCodeDetail } from "./security-code";
import { failureWording } from "./failure-wording";
import { accountNeed, type WorkdayAccountStatus } from "./workday-account";
import { pipelineStage } from "./pipeline";

export interface StopFacts {
  reason: HumanReason | null;
  /** Fields left to the user, from the run report. */
  needsYou?: number;
  /** Their labels, where the page already has them. */
  labels?: readonly string[];
  /** The handoff's own words, where the page has them. */
  detail?: string | null;
  /** A current, full proof of the form (domain/proof.ts). */
  proven?: boolean | undefined;
  /** The page that was checked is not the application (domain/ending.ts `notTheForm`). */
  notApplication?: boolean | undefined;
  /** The status of an account already saved for this employer (db/workday-accounts.ts). */
  savedAccount?: WorkdayAccountStatus | undefined;
}

const questions = (n: number) => (n === 1 ? "1 question" : n > 1 ? `${n} questions` : "Questions for you");

export function stopReason({ reason, needsYou, labels = [], detail, proven, notApplication, savedAccount }: StopFacts): string {
  if (isNoticeGate(detail)) return "Agree to the site's notice";
  if (isGreyedButton(detail)) return "Button greyed out";
  if (isSecurityCodeDetail(detail)) return "Security code needed";
  const need = accountNeed(reason, savedAccount);
  if (need) return need;
  switch (reason) {
    case "FINAL_REVIEW":
      return notApplication ? "Not the application yet" : proven ? "Ready to submit" : ENDING_TITLES.CHECK;
    case "CAPTCHA":
      return "CAPTCHA";
    case "LOGIN_REQUIRED":
      return "Sign-in needed";
    case "WORKDAY_ACCOUNT":
      return "Workday account needed";
    case "UNKNOWN_FIELD": {
      if (labels.length > 0 && labels.every((l) => /transcript/i.test(l))) return "Transcript upload";
      return questions(labels.length || needsYou || 0);
    }
    case null:
      return "Waiting for you";
  }
}

/** The one verb for that stop. */
export function stopAction(reason: HumanReason | null): "Review" | "Answer" | "Open" {
  if (reason === "FINAL_REVIEW") return "Review";
  return reason === "UNKNOWN_FIELD" ? "Answer" : "Open";
}

/**
 * Why a parked application has nothing filled in; null when something was filled, where its ending says more.
 */
export function emptyParkReason({ reason, filled, needs, notes, savedAccount }: { reason: HumanReason | null; filled?: number | undefined; needs: number; notes?: readonly string[] | undefined; savedAccount?: WorkdayAccountStatus | undefined }): string | null {
  if ((filled ?? 0) > 0) return null;
  if (isSiteBlockedNotes(notes)) return "Blocked by the site";
  const notice = noticeGateNote(notes);
  if (notice) return notice === PRIVACY_GATE_MESSAGE ? "Agree to the site's privacy notice first" : NOTICE_GATE_PREFIX;
  const need = accountNeed(reason, savedAccount);
  if (need) return need;
  switch (reason) {
    case "LOGIN_REQUIRED":
      return "Needs you to sign in";
    case "WORKDAY_ACCOUNT":
      return "Needs an account";
    case "CAPTCHA":
      return "Stopped at a CAPTCHA";
    case "FINAL_REVIEW":
      // Only a report can say so; an old row without one may well be a finished form.
      return filled === 0 ? "Nothing was filled" : null;
    case "UNKNOWN_FIELD":
      return needs > 0 ? "Couldn't finish the first page" : "Couldn't read the form";
    default:
      return null;
  }
}

export type StatusTone = "needs-you" | "active" | "submitted" | "failed" | "prepared";

export interface StatusFacts {
  status: "QUEUED" | "RUNNING" | "AWAITING_HUMAN" | "SUBMITTED" | "FAILED";
  reason: HumanReason | null;
  failureCode: string | null;
  needsYou?: number;
  tonight?: boolean;
  /** An account saved for this employer (db/workday-accounts.ts). */
  savedAccount?: WorkdayAccountStatus | undefined;
  /** Queued but held: the site rarely gets finished. */
  notReady?: boolean;
  /** Queued again by itself because everything it asked for was answered. */
  autoReturn?: boolean;
  postingClosed?: boolean;
  /** Already formatted, e.g. "Dec 22". */
  submittedOn?: string | null;
  /** A current, full proof of the form (domain/proof.ts). */
  proven?: boolean | undefined;
  notApplication?: boolean | undefined;
  /** A parked application's row and report: why it stopped, how much was filled, what it still asks. */
  parked?: { reason: HumanReason | null; filled?: number | undefined; needs: number; notes?: readonly string[] | undefined; savedAccount?: WorkdayAccountStatus | undefined } | undefined;
}

/** The one plain line under an application, and the status colour it takes. */
export function statusLine(f: StatusFacts): { text: string; tone: StatusTone } {
  switch (pipelineStage(f)) {
    case "needs-you":
      return { text: stopReason(f), tone: "needs-you" };
    case "running":
      return { text: f.autoReturn ? FINISHING : "Filling now", tone: "active" };
    case "queued":
      return { text: f.autoReturn ? FINISHING : f.notReady ? "Not ready yet" : f.tonight ? "Queued for tonight" : "Queued", tone: "prepared" };
    case "prepared": {
      const p = f.parked;
      const { ending, sentence } = endingOf({
        status: "FAILED", failureCode: "PREPARED", reason: p?.reason ?? null, needs: p?.needs ?? f.needsYou ?? 0, filled: p?.filled, proven: f.proven, notApplication: f.notApplication,
        blocked: isSiteBlockedNotes(p?.notes), notice: isPrivacyGateNotes(p?.notes), ...(f.postingClosed ? { postingClosed: true } : {}),
      })!;
      if (ending === "CANT") return { text: `${ENDING_TITLES.CANT} · ${sentence}`, tone: "prepared" };
      const empty = p ? (accountNeed(p.reason, p.savedAccount) ?? emptyParkReason(p)) : null;
      if (empty) return { text: empty, tone: "prepared" };
      const left = p?.needs ?? f.needsYou ?? 0;
      return { text: ending === "ANSWER" && left > 0 ? `${ENDING_TITLES.ANSWER} · ${left === 1 ? "1 question" : `${left} questions`}` : ENDING_TITLES[ending], tone: "prepared" };
    }
    case "submitted":
      return { text: f.submittedOn ? `Submitted · ${f.submittedOn}` : "Submitted", tone: "submitted" };
    case "failed": {
      const code = f.failureCode;
      const words = code ? failureWording(code) : "";
      // An unknown code is internal wording: never show it.
      return { text: code === "CANCELLED" ? words : words && words !== code ? words : "Something went wrong", tone: code === "CANCELLED" ? "prepared" : "failed" };
    }
  }
}
