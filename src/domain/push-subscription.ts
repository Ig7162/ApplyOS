/**
 * What a browser may register for Web Push. The server later POSTs to the endpoint, so only the known push services
 * are accepted (anything else would let a user aim our requests at an arbitrary host).
 */
import { z } from "zod";

const EXACT_HOSTS = new Set(["web.push.apple.com", "fcm.googleapis.com", "updates.push.services.mozilla.com"]);
/** Windows uses per-region hosts such as wns2-par02p.notify.windows.com. */
const HOST_SUFFIXES = [".notify.windows.com"];

export function isAllowedPushEndpoint(value: string): boolean {
  // The URL parser forgives whitespace and backslashes; an endpoint from a browser has neither.
  if (/[\s\\]/.test(value)) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port !== "" || url.username !== "" || url.password !== "") return false;
  return EXACT_HOSTS.has(url.hostname) || HOST_SUFFIXES.some((s) => url.hostname.endsWith(s));
}

const base64url = (min: number, max: number) => z.string().min(min).max(max).regex(/^[A-Za-z0-9_-]+={0,2}$/);

export const pushEndpointSchema = z.string().max(2000).refine(isAllowedPushEndpoint, "Unsupported push service");

/** The shape of PushSubscription.toJSON(). p256dh is a 65-byte key, auth a 16-byte secret. */
export const pushSubscriptionSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({ p256dh: base64url(80, 100), auth: base64url(16, 32) }),
});
export type PushSubscriptionInput = z.infer<typeof pushSubscriptionSchema>;

/** A coarse device name; the full user agent is not kept. */
export function deviceLabel(userAgent: string | null | undefined): string {
  const ua = userAgent ?? "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Windows/.test(ua)) return "Windows";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Linux/.test(ua)) return "Linux";
  return "Browser";
}
