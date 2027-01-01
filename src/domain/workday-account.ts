/** Workday account vault: the pure rules. Client safe (no node imports). */

export const WORKDAY_ACCOUNT_STATUSES = ["PENDING_VERIFICATION", "ACTIVE", "NEEDS_USER"] as const;
export type WorkdayAccountStatus = (typeof WORKDAY_ACCOUNT_STATUSES)[number];

export type WorkdayChoice = "CREATE_ACCOUNT" | "USE_SAVED_ACCOUNT";
/** What the card of a parked application leaves for the reopened run. */
export type PendingWorkdayChoice = WorkdayChoice | "OWN_SIGN_IN";

/** Sign-in presses per run. Workday locks an account after a few failures. */
export const MAX_SIGN_IN_ATTEMPTS = 2;

/** One label of lower-case letters, digits and hyphens, then optionally `wdN`, then exactly `myworkdayjobs.com`. */
const TENANT_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.wd\d{1,3})?\.myworkdayjobs\.com$/;

export const isWorkdayTenantHost = (host: string): boolean => TENANT_HOST.test(host);

/** The tenant a page belongs to, or null. https on the default port only, with no user info. */
export function workdayTenantHost(url: string): string | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") return null;
  return isWorkdayTenantHost(u.hostname) ? u.hostname : null;
}

/** Trips back to the job after a sign-in before the user is asked. */
export const MAX_RETURN_ATTEMPTS = 2;

const path = (url: string): string => (URL.canParse(url) ? new URL(url).pathname : "");
/** The Candidate Home page Workday likes to land on after a sign-in. */
export const isWorkdayHomePath = (url: string): boolean => /\/userHome(\/|$)/i.test(path(url));
/** A posting or its application (the apply pages live under the posting's path). */
export const isWorkdayJobPath = (url: string): boolean => /\/(job|details)\//i.test(path(url));

/** Where to go back to on this tenant: the first candidate that is an https page of exactly this host. */
export function workdayReturnUrl(tenantHost: string, candidates: ReadonlyArray<string | undefined>): string | null {
  return candidates.find((u): u is string => u !== undefined && workdayTenantHost(u) === tenantHost && !isWorkdayHomePath(u)) ?? null;
}

export const WORKDAY_STATUS_LABEL: Readonly<Record<WorkdayAccountStatus, string>> = {
  PENDING_VERIFICATION: "Waiting for email verification",
  ACTIVE: "Active",
  NEEDS_USER: "Needs you",
};

/** What a wall at an employer with a saved account really asks for, on every list, card and count. */
export const ACCOUNT_NEED: Readonly<Record<WorkdayAccountStatus, string>> = {
  PENDING_VERIFICATION: "Check your email to verify",
  ACTIVE: "Sign in with saved account",
  NEEDS_USER: "Needs you",
};

export const ACCOUNT_SENTENCE: Readonly<Record<WorkdayAccountStatus, string>> = {
  PENDING_VERIFICATION: "The Workday account is saved. Click the link in the email Workday sent you to verify it.",
  ACTIVE: "ApplyOS has an account saved for this employer and can sign in with it.",
  NEEDS_USER: "The saved account did not work. Sign in yourself to sort it out.",
};

/** Null where a saved account changes nothing: no account, or the stop is not a sign-in wall. */
export const accountNeed = (reason: string | null | undefined, status: WorkdayAccountStatus | undefined): string | null =>
  status && (reason === "WORKDAY_ACCOUNT" || reason === "LOGIN_REQUIRED") ? ACCOUNT_NEED[status] : null;

/** "17 check your email · 4 sign in with saved account". */
export function accountNeedText(statuses: readonly (WorkdayAccountStatus | undefined)[]): string {
  const of = (s: WorkdayAccountStatus) => statuses.filter((x) => x === s).length;
  const active = of("ACTIVE");
  const user = of("NEEDS_USER");
  return [
    of("PENDING_VERIFICATION") > 0 && `${of("PENDING_VERIFICATION")} check your email`,
    active > 0 && `${active} sign in with saved account`,
    user > 0 && `${user} ${user === 1 ? "needs" : "need"} you`,
  ].filter(Boolean).join(" · ");
}

/** Starts every "the last step of the account is yours" handoff; the push and the card single it out by this. */
const FINISH_PREFIX = "Almost done: ";
export const isWorkdayFinishDetail = (detail: string | null | undefined): detail is string => detail?.startsWith(FINISH_PREFIX) === true;

const form = (company: string | undefined): string => (company?.trim() ? `${company.trim()}'s form` : "The Workday form");
const VERIFY_THEN_RESUME = "Then open the email Workday sends, verify it, and press Resume.";

export const WORKDAY_MESSAGES = {
  approve: "This employer needs a Workday account. Choose whether ApplyOS creates it, or sign in yourself and press I'm done, resume.",
  saved: "Sign in with the account ApplyOS saved, or sign in yourself and press I'm done, resume.",
  verify: "Check your email to verify the Workday account, then press Resume.",
  finishCaptcha: (company?: string) => `${FINISH_PREFIX}${form(company)} has a CAPTCHA. Solve it and press Create Account. ${VERIFY_THEN_RESUME}`,
  finishTerms: (company?: string) => `${FINISH_PREFIX}${form(company)} needs you to tick the terms box and press Create Account. ${VERIFY_THEN_RESUME}`,
  exists: "Workday says an account with this email already exists. Sign in yourself (or reset its password), then press I'm done, resume.",
  rejected: "Workday did not accept the new account. Create it or sign in yourself, then press I'm done, resume.",
  signInFailed: "Signing in with the saved account did not work. Sign in yourself, then press I'm done, resume.",
  captcha: "The sign-in page has a CAPTCHA. Sign in yourself, then press I'm done, resume.",
  unrecognised: "Sign in or create the account yourself, then press I'm done, resume.",
  returnFailed: "Signed in to Workday, but couldn't get back to the application. Open the job and press Apply, then I'm done, resume.",
} as const;
