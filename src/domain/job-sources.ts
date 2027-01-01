import type { JobSourceAts } from "@/db/schema";

/**
 * Company job lists. Slug rules are strict because the slug is placed into a fixed API host/path: nothing a user
 * types can point the worker at another server.
 */

const SLUG = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const WORKDAY_TENANT = /^[a-z0-9][a-z0-9-]{0,62}$/;
const WORKDAY_SITE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,80}$/;

export interface JobSourceRef {
  readonly ats: JobSourceAts;
  readonly slug: string;
}

export interface WorkdaySlug {
  readonly tenant: string;
  readonly wd: number;
  readonly site: string;
}

export function parseWorkdaySlug(slug: string): WorkdaySlug | null {
  const m = /^([a-z0-9-]+)\/wd(\d{1,3})\/([A-Za-z0-9_-]+)$/.exec(slug);
  if (!m) return null;
  const [, tenant, wd, site] = m;
  if (!tenant || !wd || !site || !WORKDAY_TENANT.test(tenant) || !WORKDAY_SITE.test(site)) return null;
  const n = Number.parseInt(wd, 10);
  return n >= 1 && n <= 199 ? { tenant, wd: n, site } : null;
}

export function isValidSourceSlug(ats: JobSourceAts, slug: string): boolean {
  if (ats === "SIMPLIFY" || ats === "THEIRSTACK" || ats === "GITHUB") return false;
  return ats === "WORKDAY" ? parseWorkdaySlug(slug) !== null : SLUG.test(slug);
}

export type SourceInputResult = { ok: true; source: JobSourceRef } | { ok: false; error: string };

const HELP = "Paste a careers link (boards.greenhouse.io/…, jobs.lever.co/…, jobs.ashbyhq.com/…, …myworkdayjobs.com/…) or write greenhouse:name, lever:name, ashby:name.";

/** Turn what the user typed into a source. Only the careers-page link or an explicit `ats:slug` is accepted. */
export function parseSourceInput(raw: string): SourceInputResult {
  const text = raw.trim();
  if (!text || text.length > 300) return { ok: false, error: HELP };

  const prefixed = /^(greenhouse|lever|ashby):([A-Za-z0-9_-]+)$/i.exec(text);
  if (prefixed?.[1] && prefixed[2]) {
    const ats = prefixed[1].toUpperCase() as JobSourceAts;
    return isValidSourceSlug(ats, prefixed[2]) ? { ok: true, source: { ats, slug: prefixed[2] } } : { ok: false, error: HELP };
  }

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return { ok: false, error: HELP };
  }
  const host = url.hostname.toLowerCase();
  const first = url.pathname.split("/").filter(Boolean);

  if (host === "boards.greenhouse.io" || host === "job-boards.greenhouse.io" || host === "job-boards.eu.greenhouse.io") {
    const slug = first[0] === "embed" ? url.searchParams.get("for") : first[0];
    return slug && SLUG.test(slug) ? { ok: true, source: { ats: "GREENHOUSE", slug } } : { ok: false, error: HELP };
  }
  if (host === "jobs.lever.co" || host === "jobs.eu.lever.co") {
    return first[0] && SLUG.test(first[0]) ? { ok: true, source: { ats: "LEVER", slug: first[0] } } : { ok: false, error: HELP };
  }
  if (host === "jobs.ashbyhq.com") {
    return first[0] && SLUG.test(first[0]) ? { ok: true, source: { ats: "ASHBY", slug: first[0] } } : { ok: false, error: HELP };
  }
  const wd = /^([a-z0-9-]+)\.wd(\d{1,3})\.myworkdayjobs\.com$/.exec(host);
  if (wd?.[1] && wd[2]) {
    const site = first.find((seg) => !/^[a-z]{2}-[A-Z]{2}$/.test(seg)); // skip a locale segment such as en-US
    const slug = site ? `${wd[1]}/wd${wd[2]}/${site}` : "";
    return parseWorkdaySlug(slug) ? { ok: true, source: { ats: "WORKDAY", slug } } : { ok: false, error: HELP };
  }
  return { ok: false, error: HELP };
}

export interface StarterSource extends JobSourceRef {
  readonly label: string;
}

const gh = (slug: string, label?: string): StarterSource => ({ ats: "GREENHOUSE", slug, label: label ?? slug });
const lv = (slug: string, label?: string): StarterSource => ({ ats: "LEVER", slug, label: label ?? slug });
const ab = (slug: string, label?: string): StarterSource => ({ ats: "ASHBY", slug, label: label ?? slug });
const wd = (slug: string, label: string): StarterSource => ({ ats: "WORKDAY", slug, label });

/**
 * A starting list, written from memory and NOT verified against the live job boards. A slug that does not exist is
 * recorded as a failed source and switched off after repeated failures; users can add their own at any time.
 */
export const STARTER_SOURCES: readonly StarterSource[] = [
  gh("stripe", "Stripe"), gh("airbnb", "Airbnb"), gh("discord", "Discord"), gh("cloudflare", "Cloudflare"), gh("datadog", "Datadog"),
  gh("figma", "Figma"), gh("robinhood", "Robinhood"), gh("coinbase", "Coinbase"), gh("dropbox", "Dropbox"), gh("pinterest", "Pinterest"),
  gh("reddit", "Reddit"), gh("twilio", "Twilio"), gh("instacart", "Instacart"), gh("lyft", "Lyft"), gh("gitlab", "GitLab"),
  gh("mongodb", "MongoDB"), gh("elastic", "Elastic"), gh("okta", "Okta"), gh("duolingo", "Duolingo"), gh("brex", "Brex"),
  gh("samsara", "Samsara"), gh("checkr", "Checkr"), gh("flexport", "Flexport"), gh("scaleai", "Scale AI"), gh("anthropic", "Anthropic"),
  gh("databricks", "Databricks"), gh("vercel", "Vercel"), gh("webflow", "Webflow"), gh("mixpanel", "Mixpanel"), gh("asana", "Asana"),
  gh("squarespace", "Squarespace"), gh("carta", "Carta"), gh("affirm", "Affirm"), gh("chime", "Chime"), gh("toast", "Toast"),
  gh("gusto", "Gusto"), gh("grammarly", "Grammarly"), gh("intercom", "Intercom"), gh("peloton", "Peloton"), gh("wayfair", "Wayfair"),
  gh("etsy", "Etsy"), gh("roblox", "Roblox"), gh("fastly", "Fastly"), gh("pagerduty", "PagerDuty"), gh("amplitude", "Amplitude"),
  gh("airtable", "Airtable"), gh("pendo", "Pendo"), gh("spreedly", "Spreedly"),
  lv("palantir", "Palantir"), lv("spotify", "Spotify"),
  ab("ramp", "Ramp"), ab("openai", "OpenAI"), ab("notion", "Notion"), ab("linear", "Linear"), ab("vanta", "Vanta"), ab("retool", "Retool"),
  wd("redhat/wd5/Jobs", "Red Hat"), wd("truist/wd1/Careers", "Truist"), wd("lowes/wd5/LWS_External_CS", "Lowe's"),
  wd("wellsfargo/wd1/WellsFargoJobs", "Wells Fargo"), wd("capitalone/wd12/Capital_One", "Capital One"),
  wd("nvidia/wd5/NVIDIAExternalCareerSite", "NVIDIA"), wd("salesforce/wd12/External_Career_Site", "Salesforce"),
  wd("adobe/wd5/external_experienced", "Adobe"), wd("intel/wd1/External", "Intel"), wd("workday/wd5/Workday", "Workday"),
];
