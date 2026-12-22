/**
 * Pure classification of browser navigation errors. A transient error is one a fresh attempt a few seconds later can
 * fix (proxy or DNS hiccup, sleeping laptop waking up). Anything else (bad page, certificate error) is permanent.
 */
const TRANSIENT_NET_CODES = [
  "ERR_TUNNEL_CONNECTION_FAILED",
  "ERR_PROXY_CONNECTION_FAILED",
  "ERR_NAME_NOT_RESOLVED",
  "ERR_CONNECTION_RESET",
  "ERR_CONNECTION_CLOSED",
  "ERR_CONNECTION_REFUSED",
  "ERR_CONNECTION_TIMED_OUT",
  "ERR_TIMED_OUT",
  "ERR_NETWORK_CHANGED",
  "ERR_INTERNET_DISCONNECTED",
  "ERR_NETWORK_IO_SUSPENDED",
  "ERR_EMPTY_RESPONSE",
] as const;

const NET_CODE_RE = new RegExp(`net::(?:${TRANSIENT_NET_CODES.join("|")})\\b`);
/** Playwright's navigation timeout: "page.goto: Timeout 30000ms exceeded." Field-level timeouts are NOT navigation errors. */
const NAV_TIMEOUT_RE = /(?:page\.goto|page\.reload|navigation)[^\n]*timeout[^\n]*exceeded|timeout[^\n]*exceeded[^\n]*navigat/i;

export function isTransientNavError(message: string): boolean {
  return NET_CODE_RE.test(message) || NAV_TIMEOUT_RE.test(message);
}
