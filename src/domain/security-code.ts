/**
 * Greenhouse's emailed security code, shown after Submit is pressed: its check that a person is applying. It is the
 * user's alone. ApplyOS never reads it from mail, types it or stores it, and presses no Submit while it is asked for.
 * Pure, client safe.
 */
export const SECURITY_CODE_MESSAGE = "Greenhouse emailed you a security code. Type it on the page and press Submit.";

/** Set in the metadata of the event that says so. */
export const SECURITY_CODE_KEY = "securityCode";

export const isSecurityCodeDetail = (detail: string | null | undefined): boolean => Boolean(detail?.includes(SECURITY_CODE_MESSAGE));

/** A box asking for it: never a question to answer here, save, forecast or put to a model. */
export const isSecurityCodeLabel = (label: string): boolean => /\bsecurity[\s_-]*code\b/i.test(label);
