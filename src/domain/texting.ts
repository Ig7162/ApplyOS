/**
 * "May employers text you about your application?" Pure. Rules only, from the one answer saved on /setup: a saved No
 * answers every such permission question; a saved Yes only those that are about recruiting texts and nothing wider.
 */

const words = (text: string): string => text.toLowerCase().replace(/['\u2019]/g, "").replace(/\s+/g, " ").trim();

const TEXTING_RE = /\bsms\b|\btext(ing)? (messages?|messaging|alerts|updates|communications?)\b|\b(to )?text (you|me)\b|\b(via|by) text\b|\btexting\b/;
const PERMISSION_RE =
  /\b(permission|consent\w*|opt(ing)?[- ]?in|opt(ing)? to receive|agree\w*|authori[sz]e)\b|\b(may|can) (we|employers?|[a-z]+ text)\b|\bdo you (give|allow|want|wish)\b|\bwould you (like|prefer) to (receive|get)\b|\bby (selecting|checking|clicking|choosing)\b|\b(ok|okay) (to|if (you|we)) text\b/;
/** A wording that turns the answer round. "Reply STOP to opt out" is not one. */
const REVERSED_RE = /\b(do not|dont|not) (consent|agree|wish|want)\b|\b(like|want|wish|choose) to opt[- ]out\b|\bopt[- ]out of (receiving )?(sms|text)|\bunsubscribe\b/;
/** Wider than recruiting texts, or about something else as well: a saved Yes does not reach it. */
const WIDER_RE =
  /\bcalls?\b|\bcalling\b|\b(by|via) (tele)?phone\b|\bphone (and|or|calls?)\b|\btelephon\w*|\bvoice\b|\bauto(matic|mated)?[- ]?(telephone )?dial\w*|\bautodial\w*|\bpre[- ]?recorded\b|\bmarket\w*|\bpromot\w*|\badvertis\w*|\bany (matter|purpose|reason)\b|\bthird[- ]part\w*|\bpartners?\b|\baffiliates?\b|\bfuture (employment|job|opportunit\w*|openings?|positions?|roles?)\b|\bother (job |employment )?(opportunit\w*|openings?|positions?|roles?)\b|\btalent\b|\bnewsletter\b|\barbitrat\w*|\bbackground\b|\bregarding my employment\b/;
/** Agreeing to something else in the same breath: the user's, whatever is saved. */
const BUNDLED_RE = /\bterms\b|\bprivacy (policy|notice|statement)\b|\bconditions of\b|\bcertif\w*|\backnowledg\w*|\bsignature\b|\baccurate\b|\btrue and\b/;
/** What happens after a No says nothing about what a Yes allows ("... we will only contact you by telephone"). */
const IF_NO_RE = /(?<=^|[.!?;] )if you (?:select|choose|answer|check|say) ["\u201c]?no\b[^.!?;]*[.!?;]?/g;
const RECRUITING_RE = /\brecruit\w*|\bhiring\b|\bapplication\b|\binterview\w*|\bcandidacy\b|\bjob you applied\b/;

/** Does this ask for permission to text the applicant? */
export function isTextingQuestion(label: string): boolean {
  const t = words(label);
  return TEXTING_RE.test(t) && PERMISSION_RE.test(t) && !/^if (yes|so|no)\b/.test(t);
}

/**
 * The answer the saved preference gives: true / false, or undefined when it is the user's (nothing saved, a reversed
 * wording, or a Yes to something wider than recruiting texts). `options` are the offered texts.
 */
export function textingAnswer(label: string, saved: boolean | null | undefined, options: readonly string[] = []): boolean | undefined {
  if (saved === null || saved === undefined || !isTextingQuestion(label)) return undefined;
  const t = words(label);
  if (REVERSED_RE.test(t) || BUNDLED_RE.test(t)) return undefined;
  if (!saved) return false;
  const all = words([label, ...options].join(" ")).replace(IF_NO_RE, " ");
  return RECRUITING_RE.test(t) && !WIDER_RE.test(all) ? true : undefined;
}
