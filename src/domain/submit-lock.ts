/**
 * The submit lock: one switch for test rounds. While it is on nothing is sent, whoever asks: ApplyOS's own Submit,
 * automatic submission, or the site's button in the live view (which stays view-only). Pure, client safe.
 */
const TURN_OFF = "Turn the lock off under Profile > Automation to send anything.";

export const SUBMIT_LOCKED = `Submit is locked for a test round. ${TURN_OFF}`;
/** The site's own Submit button can be pressed by anyone holding the browser, so nobody can hold it. */
export const CONTROL_LOCKED = `Submit is locked for a test round, so you can watch but not take control. ${TURN_OFF}`;

export const confirmSubmit = (company?: string | null): string =>
  `Send this application${company ? ` to ${company}` : ""}? This can't be undone.`;

export const CONFIRM_CONTROL =
  "Take control of the real job site? Pressing the site's own Submit there sends the application, and that can't be undone.";

/** Waits with a form to send: taking control there asks first. A sign-in, check or account page has nothing to send. */
export function controlNeedsConfirm(reason: string | null): boolean {
  return reason !== "LOGIN_REQUIRED" && reason !== "WORKDAY_ACCOUNT" && reason !== "CAPTCHA";
}
