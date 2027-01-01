/**
 * A GitHub new-grad list (HTML or markdown tables: SimplifyJobs, and domain/github-lists.ts), turned into rows. Pure.
 * Only the direct employer / job board link is ever taken: never an aggregator, a redirect, LinkedIn or Indeed.
 */
import { z } from "zod";
import { isBlockedSite } from "./job-posting";
import { normalizeJobUrl } from "./job-url";

const rowSchema = z.object({
  company: z.string().min(1).max(200),
  title: z.string().min(1).max(300),
  location: z.string().max(500),
  url: z.string().max(2000),
  urlNormalized: z.string().max(2000),
  postedAt: z.date().nullable(),
  noSponsorship: z.boolean(),
  usCitizenOnly: z.boolean(),
});
export type SimplifyRow = z.infer<typeof rowSchema>;

const DAY_MS = 24 * 60 * 60_000;
const AGE_UNIT_MS: Readonly<Record<string, number>> = { h: 60 * 60_000, d: DAY_MS, w: 7 * DAY_MS, mo: 30 * DAY_MS, y: 365 * DAY_MS };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** Short names the list uses that the location matcher would not know. */
const CITY_ALIASES: Readonly<Record<string, string>> = { NYC: "New York, NY", SF: "San Francisco, CA", LA: "Los Angeles, CA" };
const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", nbsp: " " };

/** "3d" / "1mo" (age) or "Dec 22" (date posted). */
export function parsePosted(text: string, now: Date): Date | null {
  const t = text.trim().toLowerCase().replace(/^first seen\s+/, "");
  const iso = /^(20\d{2})-(\d{2})-(\d{2})$/.exec(t);
  if (iso) {
    const day = Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3]), 12);
    return day > now.getTime() + DAY_MS ? null : new Date(day);
  }
  const age = /^(\d{1,3})\s*(h|d|w|mo|y)$/.exec(t);
  if (age?.[1] && age[2]) return new Date(now.getTime() - Number(age[1]) * (AGE_UNIT_MS[age[2]] ?? DAY_MS));
  const date = /^([a-z]{3})[a-z]*\.?\s+(\d{1,2})$/.exec(t);
  const month = date?.[1] ? MONTHS.indexOf(date[1]) : -1;
  if (!date?.[2] || month < 0) return null;
  const at = Date.UTC(now.getUTCFullYear(), month, Number(date[2]), 12);
  // No year is given: a date ahead of today belongs to last year.
  return new Date(at > now.getTime() + DAY_MS ? Date.UTC(now.getUTCFullYear() - 1, month, Number(date[2]), 12) : at);
}

function cellText(cell: string): string {
  return cell
    .replace(/<summary>[\s\S]*?<\/summary>/gi, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<\/?br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#?\w+);/g, (all, name: string) => ENTITIES[name] ?? all)
    .replaceAll("**", "");
}

const clean = (text: string) => text.replace(/[\p{Extended_Pictographic}\p{Regional_Indicator}\p{Cc}\p{Cf}\uFE0F]+/gu, " ").replace(/\s+/g, " ").trim();

function locationText(cell: string): string {
  return cellText(cell)
    .split("\n")
    .map(clean)
    .filter(Boolean)
    .map((p) => CITY_ALIASES[p] ?? p)
    .join("; ")
    .slice(0, 500);
}

/** Aggregators, job search sites, link shorteners and redirect / tracking hosts: never an employer's own link. */
const NOT_EMPLOYERS = [
  "simplify.jobs", "go.vansh.nyc", "zapply.jobs", "speedyapply.com", "softwarejobs.dev", "jobright.ai", "ziprecruiter.com",
  "glassdoor.com", "monster.com", "dice.com", "builtin.com", "wellfound.com", "workatastartup.com", "joinhandshake.com",
  "jooble.org", "adzuna.com", "talent.com", "simplyhired.com", "bit.ly", "tinyurl.com", "t.co", "lnkd.in",
];

/**
 * One spelling per role: tracking removed, and the "apply" page of Lever and Ashby or a Workday locale segment reduced
 * to the address the job boards themselves publish.
 */
export function canonicalJobLink(link: string): { url: string; urlNormalized: string } | null {
  const checked = normalizeJobUrl(link.replaceAll("&amp;", "&"));
  if (!checked.ok) return null;
  const url = new URL(`https://${checked.normalized}`);
  const host = url.hostname;
  if (isBlockedSite(host) || NOT_EMPLOYERS.some((d) => host === d || host.endsWith(`.${d}`))) return null;
  if (/^jobs(\.eu)?\.lever\.co$/.test(host)) url.pathname = url.pathname.replace(/\/apply$/, "");
  else if (host === "jobs.ashbyhq.com") url.pathname = url.pathname.replace(/\/application$/, "");
  else if (host.endsWith(".myworkdayjobs.com")) url.pathname = url.pathname.replace(/^\/[a-z]{2}-[A-Z]{2}(?=\/)/, "");
  const final = normalizeJobUrl(url.toString());
  return final.ok ? { url: final.url, urlNormalized: final.normalized } : null;
}

const GREENHOUSE_BOARD = /^(?:boards|job-boards)(?:\.eu)?\.greenhouse\.io\/([A-Za-z0-9_-]+)\/jobs\/(\d+)$/;

export function greenhouseJob(urlNormalized: string): { board: string; id: string } | null {
  const m = GREENHOUSE_BOARD.exec(urlNormalized);
  return m?.[1] && m[2] ? { board: m[1], id: m[2] } : null;
}

/** Every normalized URL under which the same role may already be stored. */
export function urlVariants(urlNormalized: string): string[] {
  const gh = greenhouseJob(urlNormalized);
  if (gh) {
    return ["boards.greenhouse.io", "job-boards.greenhouse.io", "boards.eu.greenhouse.io", "job-boards.eu.greenhouse.io"].map((h) => `${h}/${gh.board}/jobs/${gh.id}`);
  }
  const link = canonicalJobLink(`https://${urlNormalized}`);
  const base = link?.urlNormalized ?? urlNormalized;
  const out = new Set([urlNormalized, base]);
  if (/^jobs(\.eu)?\.lever\.co\//.test(base)) out.add(`${base}/apply`);
  if (base.startsWith("jobs.ashbyhq.com/")) out.add(`${base}/application`);
  if (base.includes(".myworkdayjobs.com/")) out.add(base.replace("/", "/en-US/"));
  return [...out];
}

/** Sites where one job has several addresses that `urlVariants` cannot list: they are compared by `jobKey`. */
const LOOSE_HOSTS = /\.myworkdayjobs\.com$|^(www\.)?amazon\.jobs$|^jobs\.ashbyhq\.com$|^apply\.workable\.com$/;

/**
 * What makes two stored addresses the same job: Workday paths ignore case, Amazon's job number is the job, Ashby's embed
 * flag and Workable's apply page are the same posting.
 */
export function jobKey(urlNormalized: string): string {
  const [address = "", query] = urlNormalized.split("?");
  const host = address.split("/")[0] ?? "";
  if (/^(www\.)?amazon\.jobs$/.test(host)) {
    const id = /\/jobs\/(\d+)/.exec(address)?.[1];
    if (id) return `amazon.jobs/${id}`;
  }
  if (host.endsWith(".myworkdayjobs.com")) return address.toLowerCase().replace(/^([^/]+)\/[a-z]{2}-[a-z]{2}(?=\/)/, "$1") + (query ? `?${query}` : "");
  if (host === "jobs.ashbyhq.com") {
    const params = new URLSearchParams(query);
    params.delete("embed");
    const rest = params.toString();
    return `${address.toLowerCase().replace(/\/application$/, "")}${rest ? `?${rest}` : ""}`;
  }
  if (host === "apply.workable.com") return `${address.replace(/\/apply$/, "")}${query ? `?${query}` : ""}`;
  return urlNormalized;
}

/** The lower-case start every address of a loosely compared job shares; null when exact variants are enough. */
export function jobKeyPrefix(urlNormalized: string): string | null {
  const [host = "", first = ""] = (urlNormalized.split("?")[0] ?? "").split("/");
  if (!LOOSE_HOSTS.test(host)) return null;
  return host.endsWith("amazon.jobs") || host.endsWith(".myworkdayjobs.com") ? `${host}/` : `${host}/${first}/`.toLowerCase();
}

function directLink(cell: string): { url: string; urlNormalized: string } | null {
  const withoutImages = cell.replace(/!\[[^\]]*\]\([^)]*\)/g, "image");
  for (const m of withoutImages.matchAll(/href\s*=\s*["']([^"']+)["']|\]\((https?:\/\/[^)\s]+)\)/gi)) {
    const link = canonicalJobLink(m[1] ?? m[2] ?? "");
    if (link) return link;
  }
  return null;
}

interface Columns {
  company: number;
  role: number;
  location: number;
  link: number;
  posted: number;
}

function columnsOf(headers: readonly string[]): Columns | null {
  const names = headers.map((h) => clean(cellText(h)).toLowerCase());
  const find = (re: RegExp) => names.findIndex((n) => re.test(n));
  const cols = { company: find(/^company/), role: find(/^role|^position/), location: find(/^location/), link: find(/^appl|^link|^posting$/), posted: find(/^age|^date|^posted/) };
  return cols.company >= 0 && cols.role >= 0 && cols.link >= 0 ? cols : null;
}

/** Each table as its header cells and body rows of raw cells. */
function tables(text: string): { headers: string[]; rows: string[][] }[] {
  const out: { headers: string[]; rows: string[][] }[] = [];
  for (const table of text.matchAll(/<table[\s>][\s\S]*?<\/table>/gi)) {
    const headers = [...table[0].matchAll(/<th(?:\s[^>]*)?>([\s\S]*?)<\/th>/gi)].map((m) => m[1] ?? "");
    const rows = [...table[0].matchAll(/<tr[\s>][\s\S]*?<\/tr>/gi)]
      .map((tr) => [...tr[0].matchAll(/<td(?:\s[^>]*)?>([\s\S]*?)<\/td>/gi)].map((m) => m[1] ?? ""))
      .filter((cells) => cells.length > 0);
    out.push({ headers, rows });
  }
  const split = (line: string) => line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());
  const lines = text.split(/\r?\n/);
  for (let i = 0; i + 1 < lines.length; i++) {
    const head = lines[i] ?? "";
    if (!head.trim().startsWith("|") || !/^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1] ?? "")) continue;
    const rows: string[][] = [];
    let j = i + 2;
    for (; j < lines.length && (lines[j] ?? "").trim().startsWith("|"); j++) rows.push(split(lines[j] ?? ""));
    out.push({ headers: split(head), rows });
    i = j - 1;
  }
  return out;
}

export interface SimplifyList {
  /** Open rows with a usable direct link, one per role. */
  rows: SimplifyRow[];
  /** Data rows seen at all, open or not: zero means the format changed. */
  seen: number;
  skipped: number;
}

export function parseSimplifyList(text: string, now: Date): SimplifyList {
  const byKey = new Map<string, SimplifyRow>();
  let seen = 0;
  let skipped = 0;
  for (const table of tables(text)) {
    const cols = columnsOf(table.headers);
    if (!cols) continue;
    let company = "";
    for (const cells of table.rows) {
      seen += 1;
      const named = clean(cellText(cells[cols.company] ?? ""));
      // "↳" means the company of the row above.
      if (named !== "↳") company = named;
      if (cells.some((c) => c.includes("🔒"))) continue;
      const flags = `${cells[cols.company] ?? ""} ${cells[cols.role] ?? ""}`;
      const link = directLink(cells[cols.link] ?? "");
      const usCitizenOnly = flags.includes("🇺🇸");
      const parsed = link && rowSchema.safeParse({
        company,
        title: clean(cellText(cells[cols.role] ?? "")),
        location: locationText(cells[cols.location] ?? ""),
        ...link,
        postedAt: parsePosted(clean(cellText(cells[cols.posted] ?? "")), now),
        noSponsorship: usCitizenOnly || flags.includes("🛂"),
        usCitizenOnly,
      });
      if (!parsed || !parsed.success) {
        skipped += 1;
        continue;
      }
      if (!byKey.has(parsed.data.urlNormalized)) byKey.set(parsed.data.urlNormalized, parsed.data);
    }
  }
  return { rows: [...byKey.values()], seen, skipped };
}
