const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EDNS", "EAI_AGAIN"]);
const UNKNOWN_DELIVERY_CODES = new Set(["ETIMEDOUT", "ESOCKET", "ECONNRESET", "ECONNECTION", "EPIPE"]);

/**
 * A short, safe reason for a failed send. Provider errors often echo the recipient address or message text, so this
 * uses only the numeric SMTP response code and the Node error code, never the error message.
 */
export function describeMailError(err: unknown): string {
  if (typeof err === "object" && err !== null) {
    const { responseCode, code } = err as { responseCode?: unknown; code?: unknown };
    if (typeof responseCode === "number") {
      if (responseCode >= 500) return `Rejected by the mail server (SMTP ${responseCode}).`;
      if (responseCode >= 400) return `Temporarily refused by the mail server (SMTP ${responseCode}).`;
    }
    if (typeof code === "string") {
      if (code === "EAUTH") return "The mail server rejected our credentials.";
      if (NOT_SENT_CODES.has(code)) return "Could not reach the mail server, so nothing was sent.";
      if (UNKNOWN_DELIVERY_CODES.has(code)) {
        return "The connection to the mail server was interrupted. It may or may not have been delivered.";
      }
    }
  }
  return "Sending failed unexpectedly.";
}
