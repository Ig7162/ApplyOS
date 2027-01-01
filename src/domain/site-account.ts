/**
 * Accounts on job sites other than Workday: the pure rules (domain/workday-account.ts keeps Workday's). Client safe.
 * Fails closed: a site that is not clearly an employer's own sign-up is the user's.
 */
import { isSignInHost } from "./sign-in-page";
import { NEVER_DOMAINS, SHARED_SUFFIXES } from "./verification-mail";

export const SITE_ACCOUNT_SYSTEMS = ["oracle", "icims", "generic"] as const;
export type SiteAccountSystem = (typeof SITE_ACCOUNT_SYSTEMS)[number];

const under = (host: string, domains: readonly string[]): boolean => domains.some((d) => host === d || host.endsWith(`.${d}`));

const AMAZON = ["amazon.jobs", "amazon.com", "a2z.com"];
const ADP = ["adp.com", "adp.ca"];

/** Never typed into, whatever the page looks like. */
const EXCLUDED: readonly string[] = [
  ...AMAZON, ...ADP, ...NEVER_DOMAINS,
  // Sites that ban automation.
  "linkedin.com", "indeed.com", "wellfound.com", "angel.co", "workatastartup.com", "ycombinator.com",
  // Google, Microsoft and Apple sign-ins, and identity providers.
  "microsoft.com", "microsoftonline.com", "office.com", "apple.com", "icloud.com", "github.com", "facebook.com",
  "okta.com", "oktapreview.com", "okta-emea.com", "auth0.com", "onelogin.com", "pingidentity.com", "pingone.com",
  "duosecurity.com", "duo.com", "id.me", "login.gov", "clear.me", "amazoncognito.com", "b2clogin.com", "ciamlogin.com",
  // Workday has its own vault; Greenhouse's emailed code is its check that a person applies.
  "myworkdayjobs.com", "myworkday.com", "myworkdaysite.com", "greenhouse.io",
  // Their accounts are not a plain email and password.
  "taleo.net", "successfactors.com", "successfactors.eu", "sapsf.com", "sapsf.eu", "ns2cloud.com",
];

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;

const isAmazon = (host: string): boolean => under(host, AMAZON) || /(^|\.)amazon(\.com?)?\.[a-z]{2,3}$/.test(host);

function allowedHost(host: string): boolean {
  if (!HOST.test(host) || isSignInHost(`https://${host}/`)) return false;
  // Every country's Amazon.
  if (isAmazon(host) || under(host, EXCLUDED) || SHARED_SUFFIXES.some((s) => under(host, [s]))) return false;
  const labels = host.split(".");
  const [second = "", top = ""] = labels.slice(-2);
  // Government, military and banks.
  if (["gov", "mil", "bank"].includes(top) || (top.length === 2 && (second === "gov" || second === "mil"))) return false;
  return true;
}

const systemOfHost = (host: string): SiteAccountSystem =>
  under(host, ["oraclecloud.com"]) ? "oracle" : under(host, ["icims.com"]) ? "icims" : "generic";

/** A host read back from the database, checked again before it is used. */
export const isSiteAccountHost = (system: SiteAccountSystem, host: string): boolean => allowedHost(host) && systemOfHost(host) === system;

/** The account a page could belong to: https on the default port, no user info. Null = the user's. */
export function accountSystem(url: string): { system: SiteAccountSystem; host: string } | null {
  if (!URL.canParse(url)) return null;
  const u = new URL(url);
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "" || !allowedHost(u.hostname)) return null;
  const system = systemOfHost(u.hostname);
  // Oracle Cloud runs far more than recruiting.
  if (system === "oracle" && !u.pathname.startsWith("/hcmUI/CandidateExperience/")) return null;
  return { system, host: u.hostname };
}

/** Starts every "the last step of the account is yours" handoff (as Workday's does). */
const FINISH = "Almost done: ";
const VERIFY_THEN_RESUME = "Then open any email the site sends, verify it, and press Resume.";

export const SITE_ACCOUNT_MESSAGES = {
  approve: "This site needs an account. Choose Create and sign in, or sign in yourself and press I'm done, resume.",
  identify: "This site asks for your email before the application. Choose Create and sign in, or do it yourself and press I'm done, resume.",
  saved: "Sign in with the account ApplyOS saved, or sign in yourself and press I'm done, resume.",
  verify: "Check your email to verify the new account, then press Resume.",
  finishCaptcha: `${FINISH}the account form has a CAPTCHA. Solve it and press the button to create the account. ${VERIFY_THEN_RESUME}`,
  finishTerms: `${FINISH}the account form has a box only you may tick. Tick it if you agree and create the account. ${VERIFY_THEN_RESUME}`,
  identifyTerms: `${FINISH}the site has a box only you may tick. Tick it if you agree, press Next, then I'm done, resume.`,
  identifyCaptcha: `${FINISH}the email step has a CAPTCHA. Solve it, press Next, then I'm done, resume.`,
  exists: "The site says an account with this email already exists. Sign in yourself (or reset its password), then press I'm done, resume.",
  rejected: "The site did not accept the new account. Create it or sign in yourself, then press I'm done, resume.",
  signInFailed: "Signing in with the saved account did not work. Sign in yourself, then press I'm done, resume.",
  captcha: "The sign-in page has a CAPTCHA. Sign in yourself, then press I'm done, resume.",
  unrecognised: "ApplyOS can't tell how this site's account form works, so it's yours. Sign in or create the account, then press I'm done, resume.",
  amazon: "ApplyOS never creates or signs in to Amazon accounts. Sign in yourself, then press I'm done, resume.",
  adp: "ApplyOS never creates or signs in to ADP accounts, and never sends its code. Do it yourself, then press I'm done, resume.",
} as const;

export function excludedAccountWords(url: string): string | null {
  const host = URL.canParse(url) ? new URL(url).hostname : "";
  return isAmazon(host) ? SITE_ACCOUNT_MESSAGES.amazon : under(host, ADP) ? SITE_ACCOUNT_MESSAGES.adp : null;
}
