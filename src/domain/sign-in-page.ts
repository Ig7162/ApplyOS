/**
 * Identifier-first sign-in pages (the account name alone, the password on the next screen). Pure. With no password box
 * to go by, such a page looks like a short form: it must never be typed into or continued.
 */

export interface SignInFacts {
  url: string;
  title?: string | undefined;
  /** The page's visible headings. */
  headings?: readonly string[] | undefined;
  fields: ReadonlyArray<{ label: string; kind: string }>;
  controls: ReadonlyArray<{ text: string; role: string; region: string }>;
}

const norm = (text: string): string => text.replace(/\u2019/g, "'").replace(/[*\u2731]|\(required\)/gi, " ").replace(/\s+/g, " ").replace(/[\s:.]+$/, "").trim();

/** Hosts that do nothing but sign people in. */
const PROVIDERS = ["okta.com", "oktapreview.com", "auth0.com", "onelogin.com", "accounts.google.com", "login.live.com", "appleid.apple.com"];
const HOST_LABEL = /^(log-?in|sign-?in|sso|auth|idp|authentication)\d*$/;
const PATH = /(^|\/)(log[-_]?in|sign[-_]?in|users\/sign_in|sso|auth|authsvc|idp|oauth2?|authorize|saml2?)(\/|\.|$)/i;

const parse = (url: string): URL | null => (URL.canParse(url) ? new URL(url) : null);

export function isSignInHost(url: string): boolean {
  const host = parse(url)?.hostname.toLowerCase();
  if (!host) return false;
  // The last two labels are the company's own name ("auth.com" is not a sign-in host).
  return PROVIDERS.some((d) => host === d || host.endsWith(`.${d}`)) || host.split(".").slice(0, -2).some((label) => HOST_LABEL.test(label));
}

const IDENTIFIER =
  /^(?:(?:please )?(?:enter|type) )?(?:(?:your|an?) )?(?:(?:work|business|company|corporate|personal|registered) )?(?:e-?mail(?: address| id)?|user ?name|user ?id|log ?in(?: id| name)?|sign[ -]?in(?: id| name)?|account(?: name| id)?)(?:(?: ?[,/]| or| and\/or|,? or) ?(?:e-?mail(?: address)?|(?:mobile |tele)?phone(?: number)?|mobile(?: number)?|user ?name|user ?id|skype))*$/i;
/** "IBMid", "Apple ID", "Okta username". The capital "ID" / "id" suffix keeps words like "paid" out. */
const BRAND_ID = /^(?:(?:enter|type) )?(?:your )?(?:[A-Z][A-Za-z0-9]{1,20}(?: ID| id|id|ID)|[A-Z][A-Za-z0-9]{1,20} (?:user ?name|account))$/;
const REMEMBER = /^(remember (me|my [a-z ]{0,30})|(keep|stay) (me )?(signed|logged)[ -]?in|trust this (device|browser|computer))\b/i;

/** "Sign in", "Log in to IBM", "Acme | Login". Never "Sign up". */
const SIGN_IN_WORDS = /^(please )?(sign|log)[ -]?(in|on)\b|\b(sign|log)[ -]?in (to|with|using)\b|(^|[|\u2013\u2014:-] ?)(sign[ -]?in|log[ -]?in)($| ?[|\u2013\u2014:-])/i;
/** What only a sign-in page offers beside its box. A plain "Sign in" link is not here: every careers page has one. */
const ACCOUNT_HELP =
  /forgot(ten)?\b.{0,30}(\bid\b|[a-z]id\b|password|user ?name|e-?mail|account)|^(create|get|register for) (a |an |your )?(new |free )?([a-z]*id|account)\b|don'?t have an? ([a-z]*id|account)|can'?t (access|sign in to) (your )?account|^new (user|here)\b/i;
const NOT_SIGN_IN = /subscribe|newsletter|job alerts?|notify me|talent (community|network|pool)|stay (in touch|connected)/i;
const APPLICATION_START = /\b(start|begin|continue)\b.{0,20}\bapplication\b|\b(email|e-mail)\b.{0,30}\bto (apply|start)\b/i;

/** The identifier box of a page whose only fillable fields are it and "remember me"; null otherwise. */
function loneIdentifier(fields: SignInFacts["fields"]): { label: string } | null {
  const rest = fields.filter((f) => !((f.kind === "checkbox" || f.kind === "checkboxes") && REMEMBER.test(norm(f.label))));
  const [only] = rest;
  if (rest.length !== 1 || !only || !["text", "email", "tel", "unknown"].includes(only.kind)) return null;
  const label = norm(only.label);
  return IDENTIFIER.test(label) || BRAND_ID.test(label) || (only.kind === "email" && /^unlabelled field \d+/i.test(label)) ? only : null;
}

export function isIdentifierSignIn(page: SignInFacts): boolean {
  const field = loneIdentifier(page.fields);
  if (!field) return false;
  const headings = [page.title ?? "", ...(page.headings ?? [])].map(norm);
  const main = page.controls.filter((c) => c.region !== "cookie");
  const texts = [...headings, ...main.filter((c) => c.region === "main").map((c) => norm(c.text)), norm(field.label)];
  if (texts.some((t) => NOT_SIGN_IN.test(t))) return false;
  const saysSignIn =
    headings.some((t) => SIGN_IN_WORDS.test(t)) || main.some((c) => c.region === "main" && c.role === "button" && /^(sign|log)[ -]?in$/i.test(norm(c.text)));
  if (saysSignIn || isSignInHost(page.url)) return true;
  // An application's own first step may offer an account beside it.
  if (texts.some((t) => APPLICATION_START.test(t))) return false;
  const url = parse(page.url);
  return (url !== null && PATH.test(url.pathname)) || main.some((c) => ACCOUNT_HELP.test(norm(c.text)));
}

const COMPOUND_SUFFIX = /^(co|com|net|org|ac|gov)$/;

/** "IBM needs you to sign in (login.ibm.com)". The host only: never the path or query. */
export function signInMessage(url: string): string {
  const host = parse(url)?.hostname.toLowerCase().replace(/^www\./, "") ?? "";
  const labels = host.split(".");
  const at = labels.length >= 3 && COMPOUND_SUFFIX.test(labels[labels.length - 2]!) && labels[labels.length - 1]!.length === 2 ? 3 : 2;
  // A shared identity provider is named by the company's own part of the address.
  const tenant = /\.(okta|oktapreview|auth0|onelogin)\.com$/.test(host) ? labels[0] : labels[labels.length - at];
  const brand = !tenant || labels.length < 2 ? "This site" : tenant.length <= 3 ? tenant.toUpperCase() : tenant[0]!.toUpperCase() + tenant.slice(1);
  return `${brand} needs you to sign in${host ? ` (${host})` : ""}. Sign in yourself, then press I'm done, resume.`;
}
