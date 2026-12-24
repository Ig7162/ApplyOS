/** Workday account vault: the pure rules. Client safe (no node imports). */

export const WORKDAY_ACCOUNT_STATUSES = ["PENDING_VERIFICATION", "ACTIVE", "NEEDS_USER"] as const;
export type WorkdayAccountStatus = (typeof WORKDAY_ACCOUNT_STATUSES)[number];

export type WorkdayChoice = "CREATE_ACCOUNT" | "USE_SAVED_ACCOUNT";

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

export const WORKDAY_STATUS_LABEL: Readonly<Record<WorkdayAccountStatus, string>> = {
  PENDING_VERIFICATION: "Waiting for email verification",
  ACTIVE: "Active",
  NEEDS_USER: "Needs you",
};

export const WORKDAY_MESSAGES = {
  approve: "This employer needs a Workday account. Choose whether ApplyOS creates it, or sign in yourself and press I'm done, resume.",
  saved: "Sign in with the account ApplyOS saved, or sign in yourself and press I'm done, resume.",
  verify: "Check your email to verify the Workday account, then press Resume.",
  finishCaptcha: "The page has a CAPTCHA. Solve it and press Create Account yourself, verify the email Workday sends, then press Resume.",
  finishTerms: "The site asks you to accept its terms. Tick the box and press Create Account yourself, verify the email Workday sends, then press Resume.",
  exists: "Workday says an account with this email already exists. Sign in yourself (or reset its password), then press I'm done, resume.",
  rejected: "Workday did not accept the new account. Create it or sign in yourself, then press I'm done, resume.",
  signInFailed: "Signing in with the saved account did not work. Sign in yourself, then press I'm done, resume.",
  captcha: "The sign-in page has a CAPTCHA. Sign in yourself, then press I'm done, resume.",
  unrecognised: "Sign in or create the account yourself, then press I'm done, resume.",
} as const;
