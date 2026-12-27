import { normalizeJobUrl } from "./job-url";
import { isCompanyName, termsIn } from "./resume-terms";

export const MAX_POSTING_CHARS = 20_000;
/** Below this the page is almost certainly not a posting (a login wall, an error, an empty shell). */
export const MIN_POSTING_CHARS = 300;

export type PostingTargetResult =
  | { ok: true; target: string }
  | { ok: false; reason: "INVALID" | "BLOCKED_SITE" };

/** LinkedIn and Indeed forbid automated reading. The user pastes the description for those instead. */
export function isBlockedSite(host: string): boolean {
  const name = host.toLowerCase().replace(/\.+$/, ""); // "linkedin.com." is the same site
  // lnkd.in is LinkedIn's link shortener: opening it lands on LinkedIn.
  return name === "linkedin.com" || name.endsWith(".linkedin.com") || name === "lnkd.in" || name.split(".").includes("indeed");
}

/**
 * The URL that may be sent to the reader service: a public http(s) link, no credentials, no tracking parameters,
 * no fragment, and not one of the blocked sites. Reuses the same public-host check as queueing an application.
 */
export function postingTargetUrl(jobUrl: string): PostingTargetResult {
  const checked = normalizeJobUrl(jobUrl);
  if (!checked.ok) return { ok: false, reason: "INVALID" };
  const url = new URL(checked.url);
  if (isBlockedSite(url.hostname)) return { ok: false, reason: "BLOCKED_SITE" };
  // `normalized` is host + path + the query with tracking parameters removed.
  return { ok: true, target: `${url.protocol}//${checked.normalized}` };
}

/** The fixed reader host with the target appended. The host never comes from user input. */
export function jinaReaderUrl(target: string): string {
  return `https://r.jina.ai/${target}`;
}

/** Normalizes line endings, drops control characters, collapses blank runs and caps the length. */
export function cleanPostingText(raw: string): string {
  let out = "";
  for (const ch of raw.replace(/\r\n?/g, "\n")) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 0x0a || code === 0x09 || (code >= 0x20 && code !== 0x7f && code !== 0x85 && code !== 0x2028 && code !== 0x2029)) {
      out += ch;
    }
  }
  const collapsed = out.replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  return collapsed.length > MAX_POSTING_CHARS ? `${collapsed.slice(0, MAX_POSTING_CHARS)}\n[truncated]` : collapsed;
}

export function isUsablePosting(text: string): boolean {
  return text.length >= MIN_POSTING_CHARS;
}

const POSTING_SIGNALS =
  /responsibilit|requirements?\b|qualifications?\b|what you(['’]ll| will| bring)|you(['’]ll| will)\b|we(['’]re| are)? (need|looking for)|years? of [a-z ]{0,30}experience|experience (with|in|building)|job description|experience required/i;

/**
 * False for what a reader returns from a sign-in wall or an empty app shell: menus and the company's name, with nothing
 * a posting says. The employer's own name never counts as a technology signal.
 */
export function looksLikePosting(text: string, company: string): boolean {
  return POSTING_SIGNALS.test(text) || termsIn(text).filter((t) => !isCompanyName(t.name, company)).length >= 2;
}

/** `text` when it is a posting, else "". */
export const realPosting = (text: string | null | undefined, company: string): string => (text && looksLikePosting(text, company) ? text : "");

/** Where the posting text came from, or why there is none. Shown to the user after a draft is written. */
export type PostingStatus = "PASTED" | "FETCHED" | "UNAVAILABLE" | "SKIPPED_BLOCKED_SITE" | "NOT_REQUESTED";
