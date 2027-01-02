import { SECURITY_CODE_MESSAGE } from "./security-code";
import { hasTurn, morningText, summaryText, type NightReport } from "./overnight";

/**
 * Everything a push notification may say. It is shown on a locked phone and passes through Apple's or Google's
 * servers (encrypted), so it holds only a company, a role or posting title, a count and a path inside the app.
 */
export interface PushMessage {
  title: string;
  body: string;
  /** A path in this app, never a full URL. */
  url: string;
  /** Delivered even during overnight quiet hours (lib/push.ts). Never sent to the push service. */
  urgent?: boolean;
  /** The test button: sent even in vacation mode. */
  test?: boolean;
}

const MAX_NAME = 80;
const clip = (value: string): string => {
  const clean = value.replace(/[\p{Cc}\p{Cf}]+/gu, " ").replace(/\s+/g, " ").trim();
  return clean.length > MAX_NAME ? `${clean.slice(0, MAX_NAME - 1)}…` : clean;
};

/** Relative paths only: one leading slash, no backslashes or whitespace a browser would reinterpret. */
export const isAppPath = (url: string): boolean => url.length <= 200 && /^\/(?!\/)[^\\\s]*$/.test(url);

const livePath = (applicationId: string) => `/applications/${encodeURIComponent(applicationId)}/live`;

export interface ApplicationRef {
  applicationId: string;
  company: string;
  role: string;
}

export function preparedMessage(count: number): PushMessage {
  const what = count === 1 ? "1 application waiting for you" : `${count} applications waiting for you`;
  return { title: "ApplyOS", body: what, url: "/review" };
}

export function pausedForUpdateMessage(count: number): PushMessage {
  const what = count === 1 ? "1 application paused" : `${count} applications paused`;
  return { title: "ApplyOS", body: `${what} for an update — tap to finish`, url: "/review" };
}

/** The question deck (domain/question-deck.ts). Counts only; never urgent, so quiet hours hold it. */
export function questionsMessage(questions: number, applications: number, finishable: number): PushMessage {
  const q = questions === 1 ? "1 question" : `${questions} questions`;
  const jobs = (n: number) => (n === 1 ? "1 job" : `${n} jobs`);
  const body = finishable > 0 ? `${q} would finish ${jobs(finishable)}` : `${q} waiting in ${jobs(applications)}`;
  return { title: "ApplyOS", body, url: "/review/questions" };
}

/** The first of a group of similar applications went wrong, so the rest wait. A count only; never urgent. */
export function groupHeldMessage(applications: number): PushMessage {
  const a = applications === 1 ? "1 application is" : `${applications} applications are`;
  return { title: "ApplyOS", body: `A test run didn't work, so ${a} on hold`, url: "/applications" };
}

/** Counts only, so neither company is named on the lock screen. Never urgent. */
export function offerDeadlineMessage(days: number, applications: number): PushMessage {
  const when = days <= 0 ? "today" : days === 1 ? "in 1 day" : `in ${days} days`;
  const a = applications === 1 ? "1 application" : `${applications} applications`;
  return { title: "ApplyOS", body: `Offer deadline ${when} — ${a} you could nudge`, url: "/applications#nudge" };
}

/** `answerable`: the question can be answered on its own screen, so the tap lands there. */
export function needsYouMessage(app: ApplicationRef, answerable = false): PushMessage {
  const url = answerable ? `/applications/${encodeURIComponent(app.applicationId)}/ask` : livePath(app.applicationId);
  return { title: `${clip(app.company)} needs you`, body: clip(app.role), url };
}

/** The account form is filled and its last step (terms box, CAPTCHA) is the user's. */
/** Greenhouse's emailed code is the user's to type; urgent when they just pressed Submit. */
export function securityCodeMessage(app: ApplicationRef, urgent: boolean): PushMessage {
  return { title: `${app.company} needs you`, body: SECURITY_CODE_MESSAGE, url: `/applications/${app.applicationId}/live`, ...(urgent ? { urgent: true } : {}) };
}

export function finishWorkdayMessage(app: ApplicationRef): PushMessage {
  return { title: `${clip(app.company)}: finish the Workday account`, body: clip(app.role), url: livePath(app.applicationId) };
}

export function finishAccountMessage(app: ApplicationRef): PushMessage {
  return { title: `${clip(app.company)}: finish the account`, body: clip(app.role), url: livePath(app.applicationId) };
}

const readyPath = (applicationId: string) => `/applications/${encodeURIComponent(applicationId)}/ready`;

/** Filled, but the proof check (domain/proof.ts) could not prove it: never called ready. */
export function uncheckedMessage(app: ApplicationRef): PushMessage {
  return { title: `${clip(app.company)}: filled, not checked yet`, body: clip(app.role), url: readyPath(app.applicationId) };
}

/** The form is filled and waits for one tap; only sent with a full proof. `urgent` only for a run the user marked "Do it now". */
export function readyMessage(app: ApplicationRef, urgent: boolean): PushMessage {
  return { title: `${clip(app.company)} is ready — tap to review`, body: clip(app.role), url: readyPath(app.applicationId), ...(urgent ? { urgent: true } : {}) };
}

/** A form the user said looks good is filled again. `changed`: how many answers differ from what they read. */
export function refilledMessage(app: ApplicationRef, changed: number): PushMessage {
  const what = changed === 0 ? "ready to submit" : changed === 1 ? "1 answer changed, look again" : `${changed} answers changed, look again`;
  return { title: `${clip(app.company)}: ${what}`, body: clip(app.role), url: readyPath(app.applicationId) };
}

/** First-hour mode queued a strong new job. `urgent` is off during the overnight window (quiet hours then hold it back). */
export function firstHourMessage(app: ApplicationRef, urgent: boolean): PushMessage {
  return {
    title: "ApplyOS",
    body: `New: ${clip(app.company)} — ${clip(app.role)}, applying now`,
    url: livePath(app.applicationId),
    ...(urgent ? { urgent: true } : {}),
  };
}

export function submittedMessage(app: ApplicationRef): PushMessage {
  return { title: `Submitted to ${clip(app.company)}`, body: clip(app.role), url: livePath(app.applicationId), urgent: true };
}

/** `matches` must not be empty. */
export function jobAlertMessage(matches: readonly { title: string; company: string }[]): PushMessage {
  const [first] = matches;
  const one = `${clip(first?.title ?? "")} at ${clip(first?.company ?? "")}`;
  return matches.length === 1
    ? { title: "New job match", body: one, url: "/jobs" }
    : { title: `${matches.length} new job matches`, body: `${one} and ${matches.length - 1} more`, url: "/jobs" };
}

export function testMessage(): PushMessage {
  return { title: "ApplyOS", body: "Test notification. Notifications work on this device.", url: "/profile", urgent: true, test: true };
}

/** The morning summary. Counts only (domain/overnight.ts). */
export function overnightMessage(report: NightReport): PushMessage {
  return hasTurn(report)
    ? { title: "ApplyOS", body: morningText(report), url: report.prepared > 0 ? "/review/batch" : "/review" }
    : { title: "ApplyOS", body: summaryText(report), url: "/review" };
}
