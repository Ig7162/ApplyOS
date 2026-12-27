/**
 * Small pictures of the fields left to the user ("Just the question"). Pure rules for which fields may be pictured and
 * for how long. A crop can show neighbouring answers, so it is personal data: never logged, never sent to the AI.
 */
import type { FillReportEntry } from "./fill-report";
import { DEMOGRAPHIC_RE, SECRET_RE } from "./fill-report";
import { isEeoLabel, normalizeLabel } from "./form-field-mapping";
import { isOneTimeCodeLabel } from "./label-safety";

export const MAX_CROPS_PER_ATTEMPT = 12;
export const CROP_MAX_BYTES = 600 * 1024;
export const CROP_RETENTION_DAYS = 14;

/** Never pictured, by label or by any text inside the area. Passed to the page as a source string. */
export const CROP_BANNED_TEXT =
  "social security|\\bssn\\b|passport|driver'?s? licen[cs]e number|national id|tax id|\\bgender\\b|\\brace\\b|ethnicity|hispanic|veteran|disabilit|sexual orientation|transgender|date of birth|password|passcode|captcha|not a robot|verify you are human|one[- ]time|verification code|security code|\\bsign[ -]?in\\b|\\blog[ -]?in\\b";

export function cropAllowed(e: FillReportEntry): boolean {
  if (!e.required || (e.outcome !== "NEEDS_YOU" && e.outcome !== "FAILED") || e.source === "eeo" || e.kind === "password") return false;
  const text = e.wording ?? e.label;
  const n = normalizeLabel(text);
  if (isEeoLabel(text) || DEMOGRAPHIC_RE.test(n) || SECRET_RE.test(n) || isOneTimeCodeLabel(text)) return false;
  return !new RegExp(CROP_BANNED_TEXT, "i").test(text);
}
