import { isValidSourceSlug, parseSourceInput } from "./job-sources";

/** The boards the real-time feed can poll. */
/** Job board kinds that can be watched and polled one company at a time. */
export const isWatchAts = (ats: string): ats is WatchAts => ats === "GREENHOUSE" || ats === "LEVER" || ats === "ASHBY";

export type WatchAts = "GREENHOUSE" | "LEVER" | "ASHBY";

export type WatchInput = { ok: true; ats: WatchAts; token: string } | { ok: false; error: string };

const HELP =
  "Paste a Greenhouse, Lever or Ashby job or board link (boards.greenhouse.io/…, jobs.lever.co/…, jobs.ashbyhq.com/…) or write greenhouse:name. Links on a company's own site do not say which board it uses.";

const API_PATHS: Readonly<Record<string, { ats: WatchAts; prefix: readonly string[] }>> = {
  "boards-api.greenhouse.io": { ats: "GREENHOUSE", prefix: ["v1", "boards"] },
  "api.lever.co": { ats: "LEVER", prefix: ["v0", "postings"] },
  "api.eu.lever.co": { ats: "LEVER", prefix: ["v0", "postings"] },
  "api.ashbyhq.com": { ats: "ASHBY", prefix: ["posting-api", "job-board"] },
};

/** Any job or board link (or `ats:token`) -> the board to watch. Only the token is kept, never the URL. */
export function parseWatchInput(raw: string): WatchInput {
  let text = raw.trim();
  if (!text || text.length > 500) return { ok: false, error: HELP };

  let url: URL | null = null;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    url = null; // "greenhouse:name" is not a URL; parseSourceInput handles it.
  }
  if (url) {
    const api = API_PATHS[url.hostname.toLowerCase()];
    if (api) {
      const parts = url.pathname.split("/").filter(Boolean);
      const token = api.prefix.every((p, i) => parts[i] === p) ? parts[api.prefix.length] : undefined;
      return token && isValidSourceSlug(api.ats, token) ? { ok: true, ats: api.ats, token } : { ok: false, error: HELP };
    }
    if (url.hostname.toLowerCase() === "boards.eu.greenhouse.io") {
      url.hostname = "boards.greenhouse.io";
      text = url.toString();
    }
    // Job links are long; the source parser only needs the path and the `for` parameter.
    if (url.hostname.includes(".")) text = `${url.origin}${url.pathname}${url.searchParams.has("for") ? `?for=${encodeURIComponent(url.searchParams.get("for") ?? "")}` : ""}`;
  }

  const parsed = parseSourceInput(text);
  if (!parsed.ok || parsed.source.ats === "WORKDAY" || parsed.source.ats === "SIMPLIFY" || parsed.source.ats === "THEIRSTACK" || parsed.source.ats === "GITHUB") return { ok: false, error: HELP };
  return { ok: true, ats: parsed.source.ats, token: parsed.source.slug };
}
