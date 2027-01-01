import type { ApplicationPreferences, CommonAnswers, EmployerDetails, PermissionGrants, ResumeData, SetupFacts, SetupPrivate } from "@/db/types";
import { employerKey } from "./employer-details";
import type { EducationLevel } from "./posting-requirements";
import type { JobOrigin } from "./referral-source";
import { buildSourceResume, EMPTY_RESUME_FACTS, sourceText } from "./resume-facts";
import { normalizeGpa } from "./saved-choice";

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
  /** Street address and county, saved on /setup (sealed). Rules only: never in the AI context, a log or a report value. */
  addressLine1?: string;
  addressLine2?: string;
  county?: string;
  /** The company applied to; set by the worker. What "us" and "here" mean in "have you worked with us before?". */
  employerName?: string;
  /** Set when the posting or the page says the job is outside the United States. */
  jobOutsideUS?: boolean;
  linkedinUrl?: string;
  githubUrl?: string;
  portfolioUrl?: string;
  /** The user said they have no portfolio or website, and none is on the profile. */
  noPortfolio?: boolean;
  websiteUrl?: string;
  currentCompany?: string;
  currentTitle?: string;
  school?: string;
  degree?: string;
  /** Field of study / discipline of the most recent education entry. */
  educationField?: string;
  /** 'YYYY-MM' of the most recent education entry. */
  educationStart?: string;
  educationEnd?: string;
  /** GPA of the most recent education entry, as a plain number such as "3.4" (a saved "/4.0" scale is dropped). */
  gpa?: string;
  /** Saved answer; never derived from a birth date (none is stored). */
  is18OrOlder?: boolean;
  preferredCodingLanguage?: string;
  /** True/false only when the free-text work authorization says so unambiguously; otherwise undefined. */
  authorizedToWorkInUS?: boolean;
  /** Sponsorship needed now (a saved common answer wins over the preference). */
  requiresSponsorship?: boolean;
  /** Sponsorship needed at any point in the future; only from the saved common answers. */
  requiresSponsorshipFuture?: boolean;
  /** Full US state / Canadian province name the candidate lives in. */
  residenceState?: string;
  /** How the candidate usually heard of jobs, e.g. "LinkedIn", "Job board", "Company website". */
  referralSource?: string;
  /** Free text, e.g. "he/him". */
  pronouns?: string;
  /** Saved answer to "have you previously worked at the company you're applying to?". */
  previouslyEmployedAtEmployer?: boolean;
  /** Spoken languages, most preferred first; absent when none are saved. */
  languages?: string[];
  willingToRelocate?: boolean;
  /** Saved offer / recruiting-process deadline. */
  offerDeadline?: NonNullable<CommonAnswers["offerDeadline"]>;
  /** Preferred offices, best first. */
  locationPreferences?: string[];
  openToAnyLocation?: boolean;
  /** Engineering interests, best first. */
  engineeringInterests?: string[];
  /** Saved willingness to work in the office. */
  inOfficeOk?: NonNullable<CommonAnswers["inOfficeOk"]>;
  /** Saved compliance attestations (see commonAnswersSchema). */
  governmentOfficial?: boolean;
  relativeOfGovernmentOfficial?: boolean;
  conflictOfInterest?: boolean;
  referredBySeniorLeader?: boolean;
  aiToolsUsage?: NonNullable<CommonAnswers["aiToolsUsage"]>;
  /** Opt-ins for agreements made on the user's behalf (see commonAnswersSchema); absent = off. */
  autoAcknowledge?: boolean;
  autoAcceptArbitration?: boolean;
  autoESign?: boolean;
  /** The /setup `demographics` permission. */
  autoDemographicConsent?: boolean;
  /** The /setup `privacyGate` permission. */
  autoPrivacyGate?: boolean;
  eSignatureName?: string;
  /** ISO date (YYYY-MM-DD). */
  earliestStartDate?: string;
  salaryMin?: number;
  // One-time saved screening answers (saved-screening.ts). Rules only: never in the AI context or a log.
  usCitizen?: boolean;
  citizenshipCountries?: string[];
  residencyAfterCitizenship?: boolean;
  heldH1B?: boolean;
  nonCompete?: boolean;
  futureOpportunities?: boolean;
  /** The user applies only through ApplyOS, so its own history answers "have you applied before?". */
  noOutsideApplications?: boolean;
  /** companyKey()s of the user's OTHER applications; set by the worker when noOutsideApplications is on. */
  appliedCompanyKeys?: ReadonlySet<string>;
  /** Where ApplyOS found this job; set by the worker. Only used when no referral source is saved. */
  jobOrigin?: JobOrigin;
  /** Facts from /setup (setup-questions.ts). Absent = none saved. */
  setup?: SetupFacts;
  /** Private screening answer: rules only, never in the AI context, a log or a report value. */
  clearanceLevel?: NonNullable<SetupPrivate["clearanceLevel"]>;
  /** Certification names from the resume and /setup. */
  certificationNames?: string[];
  noticePeriodDays?: number;
  remotePreference?: NonNullable<ApplicationPreferences["remotePreference"]>;
  /** Set only when /setup/permissions split the certification from the other notices; else autoAcknowledge covers it. */
  autoCertify?: boolean;
  /** Normalized labels the user unlinked ("this isn't the same question"): no rule answers them. */
  unlinked?: ReadonlySet<string>;
  /** Every saved job and school, most recent first, for forms that ask for each (Workday). Absent when none. */
  history?: { work: Array<ResumeData["work"][number] & { details?: EmployerDetails }>; education: ResumeData["education"] };
  /** The candidate's own words about their work, for lists of technologies. Rules only: never in the AI context or a log. */
  resumeText?: string;
  /** The education level the captured posting requires; set by the worker. */
  requiredEducation?: EducationLevel;
}

const clean = (v: string | undefined | null): string | undefined => {
  const t = v?.trim();
  return t ? t : undefined;
};

const validGpa = (v: string | undefined): string | undefined => {
  const t = clean(v);
  return t ? (normalizeGpa(t) ?? undefined) : undefined;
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

/** Adds what /setup saved about this employer; details of a job that is gone match nothing. */
function withDetails(job: ResumeData["work"][number], saved: SetupFacts["employers"] | undefined) {
  const details = saved?.find((e) => e.key === employerKey(job));
  return details ? { ...job, details } : job;
}

/** What /setup saved (db/setup-answers.ts). */
export interface SetupInput {
  facts: SetupFacts;
  private: SetupPrivate;
  grants: PermissionGrants;
  unlinked?: ReadonlySet<string>;
}

/** `common` (saved common application answers) is optional; a null/missing value never overrides anything. */
export function buildCandidateAnswers(resume: ResumeData, prefs: ApplicationPreferences, common?: CommonAnswers, setup?: SetupInput): CandidateAnswers {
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

  const certificationNames = [...new Set([...resume.certifications.map((c) => c.name.trim()), ...(setup?.facts.certifications ?? [])].filter(Boolean))];
  // A link saved on /setup only fills what the resume lacks.
  const links = setup?.facts;
  const acknowledge = setup?.grants.terms?.on ?? common?.autoAcknowledge;

  return {
    ...(setup ? { setup: setup.facts } : {}),
    clearanceLevel: setup?.private.clearanceLevel ?? undefined,
    addressLine1: clean(setup?.private.addressLine1),
    addressLine2: clean(setup?.private.addressLine2),
    county: clean(setup?.private.county),
    certificationNames: certificationNames.length > 0 ? certificationNames : undefined,
    noticePeriodDays: prefs.noticePeriodDays,
    remotePreference: prefs.remotePreference,
    ...(setup?.grants.accuracy ? { autoCertify: setup.grants.accuracy.on } : {}),
    ...(setup?.grants.demographics?.on ? { autoDemographicConsent: true } : {}),
    ...(setup?.grants.privacyGate?.on ? { autoPrivacyGate: true } : {}),
    ...(setup?.unlinked && setup.unlinked.size > 0 ? { unlinked: setup.unlinked } : {}),
    firstName: clean(firstName),
    lastName: clean(lastName),
    fullName: basics.fullName.trim(),
    resumeText: clean(sourceText(buildSourceResume(resume, EMPTY_RESUME_FACTS))),
    email: basics.email.trim(),
    phone: clean(basics.phone),
    city: clean(basics.location.city),
    region: clean(basics.location.region),
    country: clean(basics.location.country),
    postalCode: clean(basics.location.postalCode),
    linkedinUrl: findLink(basics.links, ["linkedin.com"], /linkedin/i) ?? links?.linkedinUrl ?? undefined,
    githubUrl: findLink(basics.links, ["github.com"], /github/i) ?? links?.githubUrl ?? undefined,
    portfolioUrl: findLink(basics.links, [], /portfolio/i) ?? otherSite ?? links?.portfolioUrl ?? undefined,
    websiteUrl: findLink(basics.links, [], /website|personal|site|blog/i) ?? otherSite,
    ...(links?.noPortfolio && !links.portfolioUrl && !otherSite && !findLink(basics.links, [], /portfolio|website|personal|site|blog/i) ? { noPortfolio: true } : {}),
    currentCompany: clean(job?.company),
    currentTitle: clean(job?.title),
    school: clean(edu?.institution),
    degree: clean(edu?.degree),
    educationField: clean(edu?.field),
    educationStart: clean(edu?.startDate),
    educationEnd: clean(edu?.endDate),
    gpa: validGpa(edu?.gpa),
    is18OrOlder: common?.is18OrOlder ?? undefined,
    preferredCodingLanguage: clean(common?.preferredCodingLanguage),
    authorizedToWorkInUS: common?.authorizedToWorkUS ?? parseUsWorkAuthorization(prefs.workAuthorization),
    requiresSponsorship: common?.needsSponsorshipNow ?? prefs.requiresSponsorship,
    requiresSponsorshipFuture: common?.needsSponsorshipFuture ?? undefined,
    residenceState: clean(common?.residenceState),
    referralSource: clean(common?.referralSource),
    pronouns: clean(common?.pronouns),
    previouslyEmployedAtEmployer: common?.previouslyEmployedAtEmployer ?? undefined,
    languages: common && common.languages.length > 0 ? common.languages : undefined,
    willingToRelocate: prefs.willingToRelocate,
    offerDeadline: common?.offerDeadline ?? undefined,
    locationPreferences: common && common.locationPreferences.length > 0 ? common.locationPreferences : undefined,
    openToAnyLocation: common?.openToAnyLocation || undefined,
    engineeringInterests: common && common.engineeringInterests.length > 0 ? common.engineeringInterests : undefined,
    inOfficeOk: common?.inOfficeOk ?? undefined,
    governmentOfficial: common?.governmentOfficial ?? undefined,
    relativeOfGovernmentOfficial: common?.relativeOfGovernmentOfficial ?? undefined,
    conflictOfInterest: common?.conflictOfInterest ?? undefined,
    referredBySeniorLeader: common?.referredBySeniorLeader ?? undefined,
    aiToolsUsage: common?.aiToolsUsage ?? undefined,
    autoAcknowledge: acknowledge || undefined,
    autoAcceptArbitration: common?.autoAcceptArbitration || undefined,
    autoESign: common?.autoESign || undefined,
    eSignatureName: clean(common?.eSignatureName),
    earliestStartDate: prefs.earliestStartDate,
    salaryMin: prefs.salaryExpectation?.min,
    usCitizen: common?.usCitizen ?? undefined,
    citizenshipCountries: common && common.citizenshipCountries.length > 0 ? common.citizenshipCountries : undefined,
    residencyAfterCitizenship: common?.residencyAfterCitizenship ?? undefined,
    heldH1B: common?.heldH1B ?? undefined,
    nonCompete: common?.nonCompete ?? undefined,
    futureOpportunities: common?.futureOpportunities ?? undefined,
    noOutsideApplications: common?.noOutsideApplications || undefined,
    ...(jobs.length > 0 || schools.length > 0 ? { history: { work: jobs.map((j) => withDetails(j, setup?.facts.employers)), education: schools } } : {}),
  };
}
