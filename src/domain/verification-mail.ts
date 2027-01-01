/**
 * Verification inbox: what may be read from the user's mail, and what may be taken out of it. Pure.
 *
 * Everything here fails closed: a message, code or link that is not clearly the run's own is left to the user. Senders,
 * subjects, bodies, codes and links are never logged or stored by anyone who calls this.
 */

export type MailWant = "CODE" | "LINK_OR_CODE";
export type MailSecret = { kind: "CODE"; value: string } | { kind: "LINK"; value: string };

/** One message's envelope and the headers the checks need. */
export interface MailHead {
  uid: number;
  /** The server's arrival time, not the sender's Date header. */
  date: Date;
  fromName: string;
  fromAddress: string;
  /** Addresses in the envelope's From, and From header lines. Anything but one of each is refused. */
  fromCount: number;
  subject: string;
  /** The TOPMOST Authentication-Results header, unfolded; null when there is none. */
  authResults: string | null;
}

export interface MailBody {
  text: string;
  html: string;
}

// ---------- the run's site ----------

interface Ats {
  name: string;
  /** Hosts a run can be on. */
  pages: readonly string[];
  /** Domains the job system mails from. NONE of these has been checked against a real message. */
  senders: readonly string[];
  /** Hosts a link may point to besides the run's own. Empty = the run's own host only (one tenant per host). */
  linkHosts: readonly string[];
}

const ATS: readonly Ats[] = [
  { name: "Workday", pages: ["myworkdayjobs.com", "myworkday.com", "myworkdaysite.com"], senders: ["myworkday.com", "workday.com", "myworkdayjobs.com"], linkHosts: [] },
  { name: "Greenhouse", pages: ["greenhouse.io"], senders: ["greenhouse.io", "greenhouse-mail.io"], linkHosts: ["boards.greenhouse.io", "job-boards.greenhouse.io", "my.greenhouse.io"] },
  { name: "iCIMS", pages: ["icims.com"], senders: ["icims.com"], linkHosts: [] },
  { name: "Oracle", pages: ["oraclecloud.com"], senders: ["oraclecloud.com", "oracle.com"], linkHosts: [] },
  { name: "SmartRecruiters", pages: ["smartrecruiters.com"], senders: ["smartrecruiters.com"], linkHosts: ["jobs.smartrecruiters.com", "careers.smartrecruiters.com"] },
  { name: "Ashby", pages: ["ashbyhq.com"], senders: ["ashbyhq.com"], linkHosts: ["jobs.ashbyhq.com"] },
  { name: "Lever", pages: ["lever.co"], senders: ["lever.co"], linkHosts: ["jobs.lever.co", "jobs.eu.lever.co"] },
  { name: "Paylocity", pages: ["paylocity.com"], senders: ["paylocity.com"], linkHosts: ["recruiting.paylocity.com"] },
  { name: "UKG", pages: ["ultipro.com", "ukg.com", "ukg.net"], senders: ["ultipro.com", "ukg.com", "ukg.net"], linkHosts: [] },
  { name: "SuccessFactors", pages: ["successfactors.com", "successfactors.eu", "sapsf.com", "sapsf.eu"], senders: ["successfactors.com", "successfactors.eu", "sapsf.com", "sapsf.eu"], linkHosts: [] },
  { name: "Taleo", pages: ["taleo.net"], senders: ["taleo.net"], linkHosts: [] },
  { name: "Jobvite", pages: ["jobvite.com"], senders: ["jobvite.com"], linkHosts: ["jobs.jobvite.com"] },
  { name: "Workable", pages: ["workable.com"], senders: ["workable.com", "workablemail.com"], linkHosts: ["apply.workable.com"] },
  { name: "BambooHR", pages: ["bamboohr.com"], senders: ["bamboohr.com"], linkHosts: [] },
];

/** Never read, whatever a run is on: Google itself, free mail (anyone can send from it) and banks. */
export const NEVER_DOMAINS: readonly string[] = [
  "google.com", "googlemail.com", "gmail.com", "youtube.com", "google", "outlook.com", "hotmail.com", "live.com",
  "yahoo.com", "icloud.com", "me.com", "aol.com", "proton.me", "protonmail.com",
  "chase.com", "bankofamerica.com", "wellsfargo.com", "citi.com", "citibank.com", "capitalone.com", "usbank.com",
  "pnc.com", "truist.com", "ally.com", "discover.com", "americanexpress.com", "paypal.com", "venmo.com",
  "fidelity.com", "schwab.com", "vanguard.com", "navyfederal.org", "sofi.com", "chime.com", "robinhood.com",
  "coinbase.com", "td.com", "regions.com", "53.com",
];

/** Hosting domains where each subdomain is somebody else's. */
export const SHARED_SUFFIXES: readonly string[] = [
  "github.io", "herokuapp.com", "vercel.app", "netlify.app", "azurewebsites.net", "cloudfront.net", "appspot.com",
  "web.app", "firebaseapp.com", "pages.dev", "workers.dev", "amazonaws.com", "onrender.com", "fly.dev",
];
const SECOND_LEVEL: ReadonlySet<string> = new Set(["co", "com", "net", "org", "ac", "gov", "edu"]);

const under = (host: string, domain: string): boolean => host === domain || host.endsWith(`.${domain}`);

export function registrableDomain(host: string): string {
  const labels = host.toLowerCase().replace(/\.$/, "").split(".");
  const shared = SHARED_SUFFIXES.find((s) => under(labels.join("."), s));
  if (shared) return labels.slice(-(shared.split(".").length + 1)).join(".");
  const [second = "", top = ""] = labels.slice(-2);
  const take = top.length === 2 && SECOND_LEVEL.has(second) ? 3 : 2;
  return labels.slice(-take).join(".");
}

export interface MailSite {
  host: string;
  /** Null: a company's own site. */
  ats: string | null;
  senders: readonly string[];
  linkHosts: readonly string[];
  /** A company's own site: a link may be anywhere under this domain. */
  linkDomain: string | null;
  /** A job system many employers share: one of these must be named in the message. */
  names: { company: string; tenant: string };
}

const words = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const SUFFIX_WORDS = /( (inc|llc|ltd|limited|corp|corporation|co|company|group|holdings|technologies|the))+$/;
/** Tenant and board names that name nobody. */
const GENERIC_NAMES: ReadonlySet<string> = new Set(["careers", "career", "jobs", "job", "apply", "recruiting", "hire", "www", "talent", "external", "embed"]);

function tenantName(u: URL, ats: Ats): string {
  const [label = ""] = u.hostname.split(".");
  const name =
    ats.name === "Workday" || ats.name === "BambooHR" || ats.name === "Taleo" ? label
    : ats.name === "iCIMS" ? label.replace(/^(careers|jobs|careers[a-z]{2})-/, "")
    : ats.name === "Greenhouse" ? (u.searchParams.get("for") ?? u.pathname.split("/")[1] ?? "")
    : ats.name === "Lever" || ats.name === "Ashby" || ats.name === "SmartRecruiters" || ats.name === "Jobvite" || ats.name === "Workable" ? (u.pathname.split("/")[1] ?? "")
    : "";
  const clean = words(name);
  return clean.length >= 3 && !GENERIC_NAMES.has(clean) ? clean : "";
}

/** Why mail is never looked at for a page. Codes only: safe to log. */
export type SiteRefusal = "bad_address" | "never_site" | "no_employer_name";

/** Null when mail is never looked at for this page. */
export function mailSite(pageUrl: string, company: string | null): MailSite | null {
  const site = siteOf(pageUrl, company);
  return typeof site === "string" ? null : site;
}

export function siteRefusal(pageUrl: string, company: string | null): SiteRefusal | null {
  const site = siteOf(pageUrl, company);
  return typeof site === "string" ? site : null;
}

function siteOf(pageUrl: string, company: string | null): MailSite | SiteRefusal {
  if (!URL.canParse(pageUrl)) return "bad_address";
  const u = new URL(pageUrl);
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.username !== "" || u.password !== "" || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || /^[\d.]+$/.test(host)) return "bad_address";
  const ats = ATS.find((a) => a.pages.some((d) => under(host, d)));
  const named = words(company ?? "").replace(SUFFIX_WORDS, "");
  if (ats) {
    const names = { company: named.length >= 3 ? named : "", tenant: tenantName(u, ats) };
    if (!names.company && !names.tenant) return "no_employer_name";
    return { host, ats: ats.name, senders: ats.senders, linkHosts: [host, ...ats.linkHosts], linkDomain: null, names };
  }
  const domain = registrableDomain(host);
  if (NEVER_DOMAINS.some((d) => under(domain, d))) return "never_site";
  const shared = SHARED_SUFFIXES.some((s) => under(host, s));
  return { host, ats: null, senders: [domain], linkHosts: [host], linkDomain: shared ? null : domain, names: { company: "", tenant: "" } };
}

/** Gmail's own search, so that mail from anyone else is not even listed. */
export function gmailQuery(site: MailSite, afterMs: number): string {
  return `after:${Math.floor(afterMs / 1000)} from:(${site.senders.join(" OR ")})`;
}

// ---------- the sender ----------

const domainOf = (address: string): string => {
  const at = address.lastIndexOf("@");
  const domain = at > 0 ? address.slice(at + 1).toLowerCase() : "";
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain) ? domain : "";
};

/**
 * Gmail's verdict on the message: DKIM or DMARC passed for the From domain. Only mx.google.com is believed. Quoted
 * strings and comments go first: a sender chooses part of what they hold.
 */
export function authPassed(header: string | null, fromDomain: string): boolean {
  if (!header || !fromDomain) return false;
  let clean = header.replace(/"(?:\\.|[^"\\])*"/g, '""');
  for (let before = ""; before !== clean; ) {
    before = clean;
    clean = clean.replace(/\([^()]*\)/g, " ");
  }
  if (/["()]/.test(clean.replace(/""/g, ""))) return false;
  const [server = "", ...results] = clean.split(";").map((p) => p.trim().toLowerCase());
  if (server.split(/\s+/)[0] !== "mx.google.com") return false;
  const aligned = (value: string | undefined): boolean => {
    const domain = value?.slice(value.lastIndexOf("@") + 1) ?? "";
    return domain !== "" && registrableDomain(domain) === registrableDomain(fromDomain);
  };
  const prop = (result: string, name: string) => new RegExp(`(?:^|\\s)${name}=(\\S+)`).exec(result)?.[1];
  return results.some(
    (r) =>
      (/^dmarc=pass(\s|$)/.test(r) && aligned(prop(r, "header\\.from"))) ||
      (/^dkim=pass(\s|$)/.test(r) && aligned(prop(r, "header\\.d") ?? prop(r, "header\\.i"))),
  );
}

/** Decides from the envelope alone whether the body may be fetched at all. */
export function senderAllowed(head: MailHead, site: MailSite): boolean {
  if (head.fromCount !== 1) return false;
  const domain = domainOf(head.fromAddress);
  if (!domain || NEVER_DOMAINS.some((d) => under(domain, d))) return false;
  if (!site.senders.some((d) => under(domain, d))) return false;
  return authPassed(head.authResults, domain);
}

// ---------- the message ----------

/** A check that the applicant is a person. Theirs, whether the page or the email says it. */
export const HUMAN_CHECK_RE =
  /captcha|\bnot a (ro)?bot\b|\b(are|you ?['’]?re|you are|be|being) (a )?(real )?(human|robot|person)\b|\bhuman (verification|check)\b|\b(anti[- ]?bot|bot (check|detection|protection|prevention))\b|\bautomated (submissions?|applications?|bots?|programs?)\b|\bprov(e|ing) (that )?you/i;

const NEVER_ANYWHERE: readonly RegExp[] = [
  /\b(reset(ting)? (your |the |my )?password|password (reset|change|recovery)|forgot(ten)? (your |the )?password|change (your |the )?password|(new|temporary) password|set (up )?(a |your )(new )?password|recover your account)\b/i,
  /\b(new (sign[- ]?in|log[- ]?in|device)|security alert|unusual (activity|sign[- ]?in|log[- ]?in)|someone (just )?(signed|logged|tried|is trying)|suspicious (activity|sign[- ]?in|log[- ]?in))\b/i,
  /\b(schedule (your|an|the) interview|invit(e|ing) you to (an )?interview|pleased to (offer|extend))\b/i,
  /\b(online banking|(debit|credit) card|(card|account) ending|bank account|routing number|wire transfer|your transaction|account balance)\b/i,
  HUMAN_CHECK_RE,
];
const NEVER_SUBJECT = /\b(interview|job offer|offer letter|your offer|unsubscribe|was this you|wasn['’]?t you)\b/i;
/** A company's own domain also sends things that have nothing to do with hiring. */
const HIRING_RE = /\b(appl(y|ied|ication|icant)|careers?|jobs?|candidate|position|recruit\w*|hiring|talent)\b/i;

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
const decode = (s: string): string =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] !== "#") return ENTITIES[e.toLowerCase()] ?? m;
    const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  });

export function htmlToText(html: string): string {
  return decode(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|head|title)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<\/(p|div|td|tr|li|h[1-6])\s*>|<br\s*\/?>/gi, "\n")
      .replace(/<[^>]*>/g, " "),
  )
    .replace(/[^\S\n]+/g, " ")
    .trim();
}

const URL_RE = /\bhttps?:\/\/[^\s<>"'`\])}]+/gi;

const CUE_RE =
  /\b((verification|security|confirmation|one[- ]?time|access|sign[- ]?in|log[- ]?in|authentication)[ -]*(code|pass ?code|pin|password)|pass ?code|otp|your code|code is|(enter|use|copy)\b[^.!?]{0,40}?\bcode)\b|\bcode\s*:/gi;
const TOKEN_RE = /(?<![\p{L}\p{N}_@#/.$+%=&-])(\d{3}[ -]\d{3}|[A-Z0-9]{4,8})(?![\p{L}\p{N}_@/%=&-]|[.,]\d)/gu;
/** Numbers that name something else. */
const ID_BEFORE = /\b(req(uisition)?|job|position|reference|ref|ticket|case|employee|candidate)( ?(#|number|no\.?|id))?\s*[#:]?\s*$|#\s*$|\bid\s*[#:]?\s*$/i;

export type CodeRead = { kind: "NONE" } | { kind: "AMBIGUOUS" } | { kind: "CODE"; code: string };

/** The one code standing near code wording. Two different candidates are the user's to tell apart. */
export function extractCode(...texts: readonly string[]): CodeRead {
  const found = new Set<string>();
  for (const raw of texts) {
    const text = raw.replace(URL_RE, " ").replace(/\S+@\S+/g, " ").replace(/\s+/g, " ");
    const cues = [...text.matchAll(CUE_RE)].map((m) => [m.index, m.index + m[0].length] as const);
    if (cues.length === 0) continue;
    for (const m of text.matchAll(TOKEN_RE)) {
      const token = m[0];
      const start = m.index;
      const end = start + token.length;
      if (!/\d/.test(token)) continue;
      const near = cues.some(([from, to]) => (start >= to && start - to <= 100) || (from >= end && from - end <= 40));
      if (!near) continue;
      const before = text.slice(Math.max(0, start - 30), start);
      if (ID_BEFORE.test(before)) continue;
      if (/^(19|20)\d\d$/.test(token) && !/(code|pin)( is)?\s*:?\s*$/i.test(before)) continue;
      // A postal code after a state.
      if (/^\d{5}$/.test(token) && /\b[A-Z]{2},?\s*$/.test(before)) continue;
      found.add(token.replace(/[ -]/g, ""));
    }
  }
  const [code, ...rest] = [...found];
  if (code === undefined) return { kind: "NONE" };
  return rest.length === 0 ? { kind: "CODE", code } : { kind: "AMBIGUOUS" };
}

const VERIFY_LINK = /verif|confirm|activat|validat/i;
const NEVER_LINK = /reset|passw|forgot|unsubscri|preferences|opt-?out|declin|cancel|delet|remove|report|not[-_ ]?me|wasn['’]?t|interview|offer|change[-_]?email/i;

function hostAllowed(host: string, site: MailSite): boolean {
  if (site.linkHosts.includes(host)) return true;
  return site.linkDomain !== null && under(host, site.linkDomain);
}

/** A parameter that sends the visit somewhere else. */
function redirectsAway(u: URL, site: MailSite): boolean {
  for (const value of u.searchParams.values()) {
    let v = value;
    try {
      v = decodeURIComponent(value);
    } catch {
      /* already decoded once */
    }
    if (!/^(https?:)?\/\//i.test(v)) continue;
    const to = v.startsWith("//") ? `https:${v}` : v;
    if (!URL.canParse(to) || !hostAllowed(new URL(to).hostname.toLowerCase(), site)) return true;
  }
  return false;
}

export type LinkRead = { kind: "NONE" } | { kind: "AMBIGUOUS" } | { kind: "LINK"; url: string };

/** The one verify / confirm / activate link on the run's own site. */
export function extractLink(body: MailBody, site: MailSite): LinkRead {
  const anchors: Array<{ href: string; label: string }> = [];
  for (const m of body.html.matchAll(/<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a\s*>/gi)) {
    anchors.push({ href: decode(m[1] ?? m[2] ?? m[3] ?? "").trim(), label: htmlToText(m[4] ?? "") });
  }
  for (const m of body.text.matchAll(URL_RE)) anchors.push({ href: m[0].replace(/[.,;:!?]+$/, ""), label: "" });
  const good = new Set<string>();
  const refused = new Set<string>();
  for (const { href, label } of anchors) {
    if (!URL.canParse(href)) continue;
    const u = new URL(href);
    if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") continue;
    if (!hostAllowed(u.hostname.toLowerCase(), site)) continue;
    const rest = `${u.pathname}${u.search}${u.hash}`;
    if (NEVER_LINK.test(rest) || NEVER_LINK.test(label) || redirectsAway(u, site)) {
      refused.add(u.href);
      continue;
    }
    if (VERIFY_LINK.test(rest) || VERIFY_LINK.test(label)) good.add(u.href);
  }
  // The same address refused under one label is not taken under another.
  const [url, ...others] = [...good].filter((g) => !refused.has(g));
  if (url === undefined) return { kind: "NONE" };
  return others.length === 0 ? { kind: "LINK", url } : { kind: "AMBIGUOUS" };
}

export type MailRead = { kind: "NONE" } | { kind: "AMBIGUOUS" } | { kind: "FOUND"; secret: MailSecret };

/** Whether the message names the run's employer. */
function namesEmployer(text: string, site: MailSite): boolean {
  if (site.ats === null) return true;
  const spaced = ` ${words(text)} `;
  return [site.names.company, site.names.tenant].some(
    (n) => n !== "" && (spaced.includes(` ${n} `) || spaced.includes(` ${n.replace(/ /g, "")} `)),
  );
}

/** Why a message gave nothing. Codes only: safe to log. */
export type MailRefusal = "sender" | "never_rule" | "employer_not_named" | "no_hiring_words" | "not_account_verification" | "no_secret";

// ---------- looking back for an account's own verification ----------

/** How far back, at most, an account's verification message is looked for. */
export const VERIFICATION_LOOKBACK_MS = 14 * 24 * 60 * 60_000;
const VERIFY_WORDS = /\b(verif\w*|activat\w*)\b/i;
const ACCOUNT_WORDS = /\b(account|e-?mail)\b/i;
/** Decides from the envelope whether an older message's body is fetched at all. */
export const accountMailSubject = (subject: string): boolean => /\b(verif\w*|activat\w*|confirm\w*|account)\b/i.test(subject);

/** What a link's page says when the link is no longer good. A sentence with "if" in it is advice, not that. */
export const linkExpired = (text: string): boolean =>
  text.split(/[.!?\n]+/).some(
    (s) => !/\bif\b/i.test(s) && /\b(link|token)\b.{0,60}\b(expired|no longer (valid|active)|invalid)\b|\b(expired|invalid)\b.{0,30}\b(link|token)\b/i.test(s),
  );

/** The only controls pressed to have the site send its account verification again (lower-cased, whole text). */
export const RESEND_VERIFICATION_RE = /^resend( account| e-?mail)? verification( e-?mail)?$/;

/** What one message from an allowed sender holds. NONE: not ours, or nothing in it. */
export function readMail(head: MailHead, body: MailBody, site: MailSite, want: MailWant): MailRead {
  const read = judgeMail(head, body, site, want);
  return typeof read === "string" ? { kind: "NONE" } : read;
}

/** `accountOnly`: an older message, taken only as the link that verifies the account. */
export function judgeMail(head: MailHead, body: MailBody, site: MailSite, want: MailWant, accountOnly = false): Exclude<MailRead, { kind: "NONE" }> | MailRefusal {
  if (!senderAllowed(head, site)) return "sender";
  const fromHtml = htmlToText(body.html);
  const all = `${head.subject}\n${body.text}\n${fromHtml}`;
  if (NEVER_SUBJECT.test(head.subject) || NEVER_ANYWHERE.some((re) => re.test(all))) return "never_rule";
  if (!namesEmployer(`${head.fromName}\n${all}`, site)) return "employer_not_named";
  if (site.ats === null && !HIRING_RE.test(`${head.fromName}\n${all}`)) return "no_hiring_words";
  if (accountOnly) {
    const said = `${head.subject}\n${body.text || fromHtml}`;
    if (!VERIFY_WORDS.test(said) || !ACCOUNT_WORDS.test(said)) return "not_account_verification";
  }
  if (want === "LINK_OR_CODE") {
    const link = extractLink({ text: body.text, html: body.html }, site);
    if (link.kind === "AMBIGUOUS") return link;
    if (link.kind === "LINK") return { kind: "FOUND", secret: { kind: "LINK", value: link.url } };
  }
  // An old code is never typed.
  if (accountOnly) return "no_secret";
  // Greenhouse's security code is its check that a person is applying.
  if (site.ats === "Greenhouse") return "no_secret";
  const code = extractCode(head.subject, body.text || fromHtml, fromHtml);
  if (code.kind === "CODE") return { kind: "FOUND", secret: { kind: "CODE", value: code.code } };
  return code.kind === "NONE" ? "no_secret" : code;
}

// ---------- the page ----------

const BY_PHONE = /\b(sms|text message|texted|authenticator|authentication app|your (mobile|phone|cell)( number| phone)?)\b/i;

/** "sent to j***@gmail.com": an address says emailed as well as the word does. */
const SENT_TO_ADDRESS = /\bsent (?:[^.!?@\n]{0,40}? )?to:? {0,3}[^\s@]{1,64}@[^\s@]{1,80}\.[a-z]{2,}/i;

export type PageRefusal = "human_check" | "phone" | "no_email_wording";

/**
 * reCAPTCHA's standard footer notice, which says nothing about this code. Only the whole sentence: it must start a line
 * or follow a sentence, and end at "apply." or the end of its line.
 */
const RECAPTCHA_NOTICE_RE =
  /(?<=(?:^|[.!?\n])\s*)This\s+(?:site|page|form)\s+is\s+protected\s+by\s+reCAPTCHA(?:\s+Enterprise)?\s+and\s+(?:the\s+Google|Google['’]s)\s+Privacy\s+Policy\s+and\s+Terms\s+of\s+Service\s+apply(?:\.|(?=[^\S\n]*(?:\n|$)))/gi;

/** Why a code page is not one whose code the inbox may be asked for. Null: it is. */
export function codePageRefusal(text: string): PageRefusal | null {
  if (HUMAN_CHECK_RE.test(text.replace(RECAPTCHA_NOTICE_RE, ""))) return "human_check";
  if (BY_PHONE.test(text)) return "phone";
  return /\b(e-?mail(ed)?|inbox)\b/i.test(text) || SENT_TO_ADDRESS.test(text) ? null : "no_email_wording";
}

/** The visible text of a code page says the code was EMAILED, and that it is not a check for a person. */
export const emailedCodePage = (text: string): boolean => codePageRefusal(text) === null;

/** Said as well when a box is named too loosely ("Code") to be taken for an emailed one on its own. */
export const CODE_SENT_RE = /\b(sent|emailed|check your (e-?mail|inbox))\b/i;

/** The only wordings pressed after a code is typed. */
export const CODE_BUTTON_RE = /^(next|verify|continue|confirm|(verify|confirm)( the| my)? (code|e-?mail)|(verify|confirm) (and|&) continue|next step)$/i;
export const buttonWords = (text: string): string => text.replace(/[\u2190-\u21ff\u00bb\u203a>!]/g, "").replace(/\s+/g, " ").trim();

export const MAIL_WORDS = {
  checkingCode: "Checking your email for the code...",
  checkingLink: "Checking your email for the verification link...",
  notFound: "Couldn't find it in your email.",
  rejected: "The site didn't take the emailed code. Enter it yourself, then press I'm done, resume.",
  pressIt: "Entered the emailed code. Press the button to continue yourself, then I'm done, resume.",
  confirmed: "Confirmed your email automatically",
  noInbox: "The site emailed you a code. Connect your verification inbox or open it.",
  byPhone: "The site sent you a code by text or to an app. ApplyOS only reads emailed codes. Enter it yourself, then press I'm done, resume.",
  humanCheck: "The site words this code as a check that you're a person, so it's yours. Enter it, then press I'm done, resume.",
  asksMore: "ApplyOS only types a code on a page that asks for nothing else, so this one is yours. Enter it, then press I'm done, resume.",
  yours: "You were using the page, so ApplyOS stopped looking in your email.",
  refused: "An email from the site arrived but didn't pass ApplyOS's safety checks, so it's yours to open.",
  ambiguous: "Your email held more than one possible code or link, so it's yours to pick.",
  authFailed: "Gmail refused the app password. Test the verification inbox on your profile.",
  unreachable: "Couldn't reach Gmail to look for it.",
  noEmployer: "ApplyOS can't tell which emails are from this employer, so this one is yours to open.",
  neverSite: "ApplyOS never reads mail for this site, so this one is yours to open.",
  limit: "ApplyOS has used its two emailed codes for this run, so this one is yours.",
} as const;

export const CODE_MESSAGE = "The site sent you a one-time code. Enter it yourself, then press I'm done, resume.";

/** Whether a sign-in handoff's words are a code box's. */
export const isCodeWall = (message: string | undefined): boolean =>
  [CODE_MESSAGE, MAIL_WORDS.noInbox, MAIL_WORDS.rejected, MAIL_WORDS.pressIt, MAIL_WORDS.byPhone, MAIL_WORDS.humanCheck, MAIL_WORDS.asksMore]
    .some((m) => m === message);

/** What a parked application says when it last stopped at a code box. */
export const CODE_WALL_NOTE = "The site now asks for a code it emailed or sent you.";
