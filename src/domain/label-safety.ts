/**
 * Question labels are page text and can quote the user's own email or phone ("A code was sent to ..."). Pure.
 */
import { normalizeLabel } from "./form-field-mapping";

const LINK_RE = /\b(?:https?:\/\/|www\.)\S*[^\s.,;:!?)]/gi;
const EMAIL_RE = /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/gu;
const PHONE_RE = /(?:\+|\()?\d[\d\s().-]{6,}\d/g;
/** Fewer digits is more likely a year range ("2025 - 2026") than a phone number. */
const PHONE_MIN_DIGITS = 9;

/** The label with links, email addresses and phone numbers replaced. */
export function scrubLabel(label: string): string {
  return label
    .replace(LINK_RE, "[link]")
    .replace(EMAIL_RE, "[email]")
    .replace(PHONE_RE, (m) => (m.replace(/\D/g, "").length >= PHONE_MIN_DIGITS ? "[number]" : m));
}

export const hasPersonalData = (label: string): boolean => scrubLabel(label) !== label;

const ONE_TIME_CODE_RE =
  /\b(verification|security|confirmation|authentication|one time|login|sign in|access) (code|pin|passcode)\b|\botp\b|\bone time (password|passcode)\b|\b\d{1,2} (character|digit) (code|pin)\b|\bcode (that )?(was |we )?(sent|emailed|texted)\b|captcha|\bnot a robot\b|\bverify (that )?you ?(are|re) (a )?human\b|\bare you (a )?human\b/;

/** A one-time code or CAPTCHA prompt: its answer is never predicted, shared between forms or saved. */
export function isOneTimeCodeLabel(label: string): boolean {
  return ONE_TIME_CODE_RE.test(normalizeLabel(label));
}

/** The stand-in the generic scan gives a field nothing names: it says nothing another form or a model could use. */
export const isUnlabelledField = (label: string): boolean => /^unlabelled field \d+ on this page\b/i.test(label.trim());

/**
 * The bare "Name" / "Date" boxes that sit under a self-identification or signature statement. Report entries carry no
 * section, so the bare wording alone counts.
 */
export function isSignatureBlockLabel(label: string): boolean {
  return /^((your )?name|date|signature date|date signed|today ?s date|todays date|today s date|date of signature)$/.test(normalizeLabel(label));
}

/** A word that only joins two boxes ("to" between a minimum and a maximum) is no question. */
const CONNECTOR_RE = /^(to|and|or|through|thru|from|until|-|\u2013|\u2014|&|~|\/)$/i;

/** A label too short or too empty to say what is asked: never a model's, never remembered. */
export function isMeaninglessLabel(label: string): boolean {
  const bare = label.replace(/\([^)]*\)/g, " ").replace(/[*\u2731:?]/g, " ").trim();
  return CONNECTOR_RE.test(bare) || (bare.match(/\p{L}/gu)?.length ?? 0) < 2;
}
