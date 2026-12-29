/** The link in a "Forgot password?" mail. Pure. */

export const RESET_LINK_MINUTES = 30;

/** The token stands after the "#", which browsers never send: it reaches no server log and no other site. */
export const resetLink = (baseURL: string, token: string): string => `${new URL("/reset-password", baseURL).toString()}#${encodeURIComponent(token)}`;

/** No name from the account in it: anyone can sign up with someone else's email and any text as the name. */
export function resetMailText(link: string): string {
  return [
    "Someone asked for a new password for the ApplyOS account with this email address.",
    `Choose it here. The link works once, for ${RESET_LINK_MINUTES} minutes:\n${link}`,
    "If this wasn't you, ignore this email. Your password stays as it is.",
  ].join("\n\n");
}
