/** Pure URL rules of the generic filler. */

const parse = (url: string): URL | null => (URL.canParse(url) ? new URL(url) : null);
const under = (host: string, domains: readonly string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));

/** Sites where applying needs an account of the candidate's own, or that forbid automation: always the human's. */
const ACCOUNT_SITES: ReadonlyArray<{ name: string; domains: readonly string[] }> = [
  { name: "Workday", domains: ["myworkdayjobs.com", "myworkday.com", "myworkdaysite.com"] },
  { name: "iCIMS", domains: ["icims.com"] },
  { name: "Taleo", domains: ["taleo.net"] },
  { name: "SuccessFactors", domains: ["successfactors.com", "successfactors.eu", "sapsf.com", "sapsf.eu", "ns2cloud.com"] },
  { name: "LinkedIn", domains: ["linkedin.com"] },
  { name: "Indeed", domains: ["indeed.com"] },
];

export function accountSite(url: string): string | null {
  const host = parse(url)?.hostname.toLowerCase();
  return host ? (ACCOUNT_SITES.find((s) => under(host, s.domains))?.name ?? null) : null;
}

/** Sites that ban automated access: read by the human only, never filled. */
export function isForbidden(url: string): boolean {
  const site = accountSite(url);
  return site === "LinkedIn" || site === "Indeed";
}

/** Applicant tracking systems a job page may send the candidate to. A link to any other domain is the human's. */
const ATS_DOMAINS: readonly string[] = [
  "greenhouse.io", "lever.co", "ashbyhq.com", "myworkdayjobs.com", "myworkday.com", "myworkdaysite.com", "icims.com",
  "smartrecruiters.com", "workable.com", "bamboohr.com", "jobvite.com", "taleo.net", "successfactors.com",
  "successfactors.eu", "sapsf.com", "sapsf.eu", "ns2cloud.com", "rippling.com", "breezy.hr", "applytojob.com", "recruitee.com",
  "teamtailor.com", "personio.com", "personio.de",
];

export function isAtsUrl(url: string): boolean {
  const u = parse(url);
  return u !== null && u.protocol === "https:" && under(u.hostname.toLowerCase(), ATS_DOMAINS);
}

export function sameOrigin(a: string, b: string): boolean {
  const x = parse(a);
  const y = parse(b);
  return x !== null && y !== null && x.origin === y.origin && x.protocol.startsWith("http");
}

/** The local fixture site (dev and tests). Real job links are public hosts, which always have a dot. */
export function isFixtureUrl(url: string): boolean {
  const u = parse(url);
  if (!u || u.protocol !== "http:") return false;
  const host = u.hostname.toLowerCase();
  return host === "127.0.0.1" || !host.includes(".");
}
