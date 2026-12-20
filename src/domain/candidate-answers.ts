import type { ApplicationPreferences, ResumeData } from "@/db/types";

/**
 * Flat, read-only view of what a form may be answered with. Built from the resume and the non-EEO preferences only
 * (EEO answers are never part of it). A missing value means "unknown": the form filler must hand the field to a human
 * rather than guess.
 */
export interface CandidateAnswers {
  firstName?: string;
  lastName?: string;
  fullName: string;
  email: string;
  phone?: string;
  city?: string;
  region?: string;
  country?: string;
  postalCode?: string;
  linkedinUrl?: string;
  githubUrl?: string;
  portfolioUrl?: string;
  websiteUrl?: string;
  currentCompany?: string;
  currentTitle?: string;
  school?: string;
  degree?: string;
  /** True/false only when the free-text work authorization says so unambiguously; otherwise undefined. */
  authorizedToWorkInUS?: boolean;
  requiresSponsorship?: boolean;
  willingToRelocate?: boolean;
  /** ISO date (YYYY-MM-DD). */
  earliestStartDate?: string;
  salaryMin?: number;
}

const clean = (v: string | undefined | null): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

function hostOf(url: string): string | null {
  if (!URL.canParse(url)) return null;
  return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
}

/** Finds a link by host first, then by label. Never returns anything that is not an http(s) URL. */
function findLink(links: ResumeData["basics"]["links"], hosts: string[], labels: RegExp): string | undefined {
  const usable = links.filter((l) => /^https?:\/\//i.test(l.url));
  const byHost = usable.find((l) => {
    const h = hostOf(l.url);
    return h !== null && hosts.some((x) => h === x || h.endsWith(`.${x}`));
  });
  return (byHost ?? usable.find((l) => labels.test(l.label)))?.url;
}

const SOCIAL_HOSTS = ["linkedin.com", "github.com", "gitlab.com", "twitter.com", "x.com", "facebook.com", "instagram.com"];

/** Work authorization is free text. Only answer "yes" when it clearly says the person may work in the US. */
export function parseUsWorkAuthorization(text: string | undefined): boolean | undefined {
  const t = clean(text)?.toLowerCase().replace(/[_-]+/g, " ");
  if (!t) return undefined;
  if (/\b(not|no|un)\s*(legally\s*)?(authorized|authorised|eligible)\b|\bunauthorized\b|\bneed(s)?\s+(a\s+)?(visa|sponsorship)\b|\brequire(s)?\s+(a\s+)?(visa|sponsorship)\b/.test(t)) {
    return false;
  }
  if (/\b(us|u s|usa|united states)\s+citizen\b|\bcitizen\b|\bpermanent resident\b|\bgreen card\b|\bauthorized to work\b|\bauthorised to work\b/.test(t)) {
    return true;
  }
  return undefined;
}

export function buildCandidateAnswers(resume: ResumeData, prefs: ApplicationPreferences): CandidateAnswers {
  const { basics } = resume;
  const parts = basics.fullName.trim().split(/\s+/).filter(Boolean);
  const firstName = parts.length > 0 ? parts[0] : undefined;
  const lastName = parts.length > 1 ? parts.slice(1).join(" ") : undefined;

  // Most recent job: an open-ended one first, else the latest end date.
  const jobs = [...resume.work].sort((a, b) => (b.endDate ?? "9999-99").localeCompare(a.endDate ?? "9999-99") || b.startDate.localeCompare(a.startDate));
  const job = jobs[0];
  const schools = [...resume.education].sort((a, b) => (b.endDate ?? "").localeCompare(a.endDate ?? ""));
  const edu = schools[0];

  const otherSite = basics.links.find((l) => {
    const h = hostOf(l.url);
    return /^https?:\/\//i.test(l.url) && h !== null && !SOCIAL_HOSTS.some((x) => h === x || h.endsWith(`.${x}`));
  })?.url;

  return {
    firstName: clean(firstName),
    lastName: clean(lastName),
    fullName: basics.fullName.trim(),
    email: basics.email.trim(),
    phone: clean(basics.phone),
    city: clean(basics.location.city),
    region: clean(basics.location.region),
    country: clean(basics.location.country),
    postalCode: clean(basics.location.postalCode),
    linkedinUrl: findLink(basics.links, ["linkedin.com"], /linkedin/i),
    githubUrl: findLink(basics.links, ["github.com"], /github/i),
    portfolioUrl: findLink(basics.links, [], /portfolio/i) ?? otherSite,
    websiteUrl: findLink(basics.links, [], /website|personal|site|blog/i) ?? otherSite,
    currentCompany: clean(job?.company),
    currentTitle: clean(job?.title),
    school: clean(edu?.institution),
    degree: clean(edu?.degree),
    authorizedToWorkInUS: parseUsWorkAuthorization(prefs.workAuthorization),
    requiresSponsorship: prefs.requiresSponsorship,
    willingToRelocate: prefs.willingToRelocate,
    earliestStartDate: prefs.earliestStartDate,
    salaryMin: prefs.salaryExpectation?.min,
  };
}
