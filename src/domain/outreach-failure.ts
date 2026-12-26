/** A stored send failure in plain words for the page: server reply numbers stay in the record, not on screen. */
export function plainSendFailure(reason: string): string {
  return reason
    .replace(/\s*\(SMTP \d{3}\)/gi, "")
    .replace(/\bSMTP \d{3}\b:?\s*/gi, "")
    .replace("rejected our credentials", "rejected this server's sign-in")
    .trim() || "Sending failed unexpectedly.";
}
