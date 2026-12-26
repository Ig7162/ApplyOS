/**
 * A site's "you are blocked" page. Pure, client safe. Such a page is never worked around, retried or reloaded: the user
 * applies in their own browser.
 */

export const SITE_BLOCKED_MESSAGE = "This site blocks automated browsers. Apply in your own browser.";

/** A block page is short: a job description that merely uses these words is not one. */
const MAX_BLOCK_PAGE_CHARS = 1500;
const BLOCK_RE =
  /access (to this (page|site|resource) )?(is |has been )?(temporarily )?(restricted|denied|blocked)|unusual (activity|traffic) (from|on) your|you(\u2019|')?(ve| have| are| were)( been)? blocked|request (was |has been )?blocked|automated (\(bot\) )?activity|\b403\b.{0,20}forbidden|forbidden.{0,20}\b403\b|you (don(\u2019|')?t|do not) have permission to access/i;

export function isBlockPageText(text: string): boolean {
  const t = text.replace(/\s+/g, " ").trim();
  return t !== "" && t.length <= MAX_BLOCK_PAGE_CHARS && BLOCK_RE.test(t);
}

/** DataDome's frame says "t=bv" when the visitor is blocked outright ("t=fe" is a puzzle the user can solve). */
export const isBlockFrame = (src: string): boolean => /^https:\/\/[^/]*captcha-delivery\.com\/.*[?&]t=bv(&|$)/i.test(src);

/** Was this application parked because the site blocked the browser? */
export const isSiteBlockedNotes = (notes: readonly string[] | undefined): boolean => notes?.includes(SITE_BLOCKED_MESSAGE) === true;

/** A privacy notice the site wants agreed to before the application, and the user has not let ApplyOS agree. */
export const PRIVACY_GATE_MESSAGE =
  "The site wants you to agree to its privacy notice first. Agree there yourself, or turn on \"Press 'Consent & Continue'\" under Setup, Permissions.";

export const isPrivacyGateNotes = (notes: readonly string[] | undefined): boolean => notes?.includes(PRIVACY_GATE_MESSAGE) === true;
