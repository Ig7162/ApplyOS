/**
 * Job URL normalization and validation. Pure.
 * ATS job ids sometimes live in the query string (e.g. Greenhouse `gh_jid`), so only a known
 * list of tracking parameters is stripped and everything else is kept.
 */

const TRACKING_PARAM = [
  /^utm_/i,
  /^gclid$/i,
  /^fbclid$/i,
  /^msclkid$/i,
  /^mc_(cid|eid)$/i,
  /^_hs(enc|mi)$/i,
  /^li_fat_id$/i,
  /^gh_src$/i,
  /^lever-(source|origin)$/i,
  /^(ref|referrer|refid|trk|trackingid|source|src)$/i,
];

export type AtsProvider = "greenhouse" | "lever" | "ashby" | "workday";

export function detectAts(url: URL): AtsProvider | null {
  const h = url.hostname;
  if (h === "greenhouse.io" || h.endsWith(".greenhouse.io")) return "greenhouse";
  if (h === "lever.co" || h.endsWith(".lever.co")) return "lever";
  if (h === "ashbyhq.com" || h.endsWith(".ashbyhq.com")) return "ashby";
  if (h.endsWith(".myworkdayjobs.com") || h.endsWith(".myworkdaysite.com")) return "workday";
  return null;
}

export type JobUrlResult =
  | { ok: true; normalized: string; url: string; ats: AtsProvider | null }
  | { ok: false; error: string };

function isPrivateHost(host: string): boolean {
  if (host.startsWith("[") || host.includes(":")) return true; // IPv6 literals are never job boards
  if (!host.includes(".")) return true; // localhost, docker service names
  if (/\.(local|localhost|internal|lan|home|corp|intranet)$/.test(host)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (m) return true; // bare IPv4 literals: reject outright rather than enumerate ranges
  if (/^\d+$/.test(host.split(".").pop() ?? "")) return true; // numeric TLD tricks like 127.1 or 2130706433
  return false;
}

/** Validate a user-supplied job URL and compute its dedupe key. */
export function normalizeJobUrl(input: string): JobUrlResult {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return { ok: false, error: "Enter a full URL starting with https://" };
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { ok: false, error: "Only http(s) links are supported." };
  if (u.username || u.password) return { ok: false, error: "Links with embedded credentials are not allowed." };
  if (isPrivateHost(u.hostname)) return { ok: false, error: "That host isn't a public job site." };

  const kept = [...u.searchParams.entries()]
    .filter(([k]) => !TRACKING_PARAM.some((re) => re.test(k)))
    .sort(([a, av], [b, bv]) => (a === b ? av.localeCompare(bv) : a.localeCompare(b)));

  const path = u.pathname.length > 1 ? u.pathname.replace(/\/+$/, "") : "";
  const query = kept.length ? `?${new URLSearchParams(kept).toString()}` : "";
  // URL already lowercases the host and drops default ports; the fragment is never part of the key.
  const normalized = `${u.host}${path}${query}`;
  const clean = new URL(u.toString());
  clean.hash = "";
  return { ok: true, normalized, url: clean.toString(), ats: detectAts(u) };
}
