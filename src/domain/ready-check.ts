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

export const SEND_CODE_MESSAGE = "The site wants to send you a verification code first. Send it yourself, then press I'm done, resume.";

export function dialogMessage(heading: string): string {
  const safe = scrubLabel(tidy(heading)).slice(0, 80).trim();
  return `A pop-up is in the way${safe ? ` ("${safe}")` : ""}. Deal with it, then press I'm done, resume.`;
}
