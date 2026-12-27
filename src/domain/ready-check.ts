/**
 * What stands between the agent loop and saying a form is filled. Pure. "Ready to submit" is only ever said about a
 * form something was filled on, with nothing left to press but the button that sends it.
 */
import { scrubLabel } from "./label-safety";

/** A dialog over the page: what it says and what it offers. */
export interface DialogFacts {
  heading: string;
  text: string;
  buttons: readonly string[];
  /** A box inside it holds something. */
  filled: boolean;
  /** Boxes of its own to type or choose in (not ticks). */
  boxes?: number | undefined;
  /** Boxes of the page outside it that it lies over. */
  covers?: number | undefined;
  /** File inputs inside it, and every other input, choice or tick. */
  uploads?: number | undefined;
  others?: number | undefined;
}

const tidy = (s: string): string => s.replace(/\u2019/g, "'").replace(/\s+/g, " ").trim();

const SEND_BUTTON = /^(send( (me )?((a|the) )?(verification |security )?code)?|text me( a code)?|email me( a code)?|send (a )?(text|sms|e-?mail)|get (a |the )?code)$/i;
const CODE_WORDS = /\b(verification|security|one[- ]time|access|confirmation|authentication) (code|passcode|pin)\b|\bpasscode\b|\bverify (it's you|your identity)\b/i;
const SENDS = /\bsubmit\b|send (my )?application|\bfinish\b|complete (my )?application/i;

/** "Shall we send you a code?" Pressing it messages the user's phone or inbox, so that press is theirs. */
export const offersToSendCode = (d: DialogFacts | undefined): boolean =>
  d !== undefined && d.buttons.some((b) => SEND_BUTTON.test(tidy(b))) && CODE_WORDS.test(tidy(`${d.heading} ${d.text}`));

/** A dialog that is not the application itself: nothing in it is filled and nothing in it sends the form. */
export const blocksThePage = (d: DialogFacts | undefined): boolean => d !== undefined && !d.filled && !d.buttons.some((b) => SENDS.test(tidy(b)));

/** A dialog lying over the form: nothing under it can be filled until it is dealt with. */
export const coversTheForm = (d: DialogFacts | undefined): boolean =>
  blocksThePage(d) && (d!.covers ?? 0) > 0 && ((d!.boxes ?? 0) === 0 || asksToAgree(d!));

const AGREE_BUTTON = /^(i )?(agree|accept|consent|acknowledge)( (&|and) (continue|proceed))?$/i;

/** It wants an agreement, which is never ApplyOS's to give (the one exception: clicks.ts `privacyGate`). */
export const asksToAgree = (d: DialogFacts): boolean => d.buttons.some((b) => AGREE_BUTTON.test(tidy(b)));

const RESUME_WORDS = /\b(resume|r\u00e9sum\u00e9|cv)\b/i;
/** Anything besides the resume: an agreement, an account, another document. */
const MORE_THAN_A_RESUME = /\b(agree\w*|consent\w*|terms|privacy|policy|acknowledg\w*|certif\w*|authori[sz]\w*|signature|sign[ -]?(in|up)|log[ -]?in|account|password|captcha|robot|cover letter|transcript|sms|text messages?)\b/i;
const RESUME_BUTTON = /^((upload|choose|select|attach|browse)( (a|your|my|the))?( (resume|r\u00e9sum\u00e9|cv|file))?|close|\u00d7|x)$/i;

/** A dialog that asks for the resume and nothing else: giving it the file is all there is to it. */
export function isResumeGate(d: DialogFacts | undefined): boolean {
  // Not `filled`: once it holds the file it is still the same pop-up.
  if (!d || d.uploads !== 1 || d.others !== 0) return false;
  const words = tidy(`${d.heading} ${d.text}`);
  return RESUME_WORDS.test(words) && !MORE_THAN_A_RESUME.test(words) && d.buttons.every((b) => RESUME_BUTTON.test(tidy(b)));
}

export const RESUME_GATE_STUCK = "The site's resume pop-up stayed open after ApplyOS gave it your resume. Deal with it, then press I'm done, resume.";

export const SEND_CODE_MESSAGE = "The site wants to send you a verification code first. Send it yourself, then press I'm done, resume.";

export function dialogMessage(heading: string): string {
  const safe = scrubLabel(tidy(heading)).slice(0, 80).trim();
  return `A pop-up is in the way${safe ? ` ("${safe}")` : ""}. Deal with it, then press I'm done, resume.`;
}
