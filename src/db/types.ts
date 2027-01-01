import { z } from "zod";
import { AI_USAGE_LEVELS } from "@/domain/compliance-answers";
import { COUNTRIES } from "@/domain/countries";

/**
 * Zod schemas for every jsonb column. Drizzle's `$type<>()` is compile-time only,
 * so ALWAYS run `Schema.parse()` before writing to a jsonb column.
 */

// ---------- Resume (JSON Resume-style) ----------

const yearMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, "Expected YYYY-MM");

export const resumeDataSchema = z.object({
  schemaVersion: z.literal(1),
  basics: z.object({
    fullName: z.string().min(1),
    email: z.string().email(),
    phone: z.string().optional(),
    location: z.object({
      city: z.string().optional(),
      region: z.string().optional(),
      country: z.string().min(1),
      postalCode: z.string().optional(),
    }),
    links: z.array(z.object({ label: z.string(), url: z.string().url() })).default([]),
    summary: z.string().optional(),
  }),
  work: z
    .array(
      z.object({
        company: z.string(),
        title: z.string(),
        location: z.string().optional(),
        startDate: yearMonth,
        endDate: yearMonth.nullable(),
        highlights: z.array(z.string()).default([]),
      }),
    )
    .default([]),
  education: z
    .array(
      z.object({
        institution: z.string(),
        degree: z.string().optional(),
        field: z.string().optional(),
        startDate: yearMonth.optional(),
        endDate: yearMonth.optional(),
        gpa: z.string().optional(),
      }),
    )
    .default([]),
  skills: z.array(z.object({ name: z.string(), keywords: z.array(z.string()).default([]) })).default([]),
  certifications: z
    .array(z.object({ name: z.string(), issuer: z.string().optional(), date: yearMonth.optional() }))
    .default([]),
  projects: z
    .array(
      z.object({
        name: z.string(),
        url: z.string().url().optional(),
        description: z.string().optional(),
        highlights: z.array(z.string()).default([]),
      }),
    )
    .default([]),
});
export type ResumeData = z.infer<typeof resumeDataSchema>;

// ---------- EEO defaults ----------

/** Every EEO answer defaults to DECLINE. The worker must answer DECLINE everywhere while `consentedAt` is null. */
const declinable = <T extends z.ZodTypeAny>(schema: T) => z.union([z.literal("DECLINE"), schema]);

export const eeoDefaultsSchema = z.object({
  gender: declinable(z.string()).default("DECLINE"),
  raceEthnicity: declinable(z.array(z.string())).default("DECLINE"),
  hispanicLatino: declinable(z.boolean()).default("DECLINE"),
  veteranStatus: declinable(z.string()).default("DECLINE"),
  disabilityStatus: declinable(z.string()).default("DECLINE"),
  consentedAt: z.string().datetime().nullable().default(null),
});
export type EeoDefaults = z.infer<typeof eeoDefaultsSchema>;
export const EEO_ALL_DECLINE: EeoDefaults = eeoDefaultsSchema.parse({});

// ---------- Non-EEO screening answers ----------

export const applicationPreferencesSchema = z.object({
  workAuthorization: z.string().optional(),
  requiresSponsorship: z.boolean().optional(),
  willingToRelocate: z.boolean().optional(),
  remotePreference: z.enum(["REMOTE", "HYBRID", "ONSITE", "ANY"]).optional(),
  salaryExpectation: z.object({ min: z.number().int().nonnegative(), currency: z.string().length(3) }).optional(),
  noticePeriodDays: z.number().int().nonnegative().optional(),
  earliestStartDate: z.string().date().optional(),
});
export type ApplicationPreferences = z.infer<typeof applicationPreferencesSchema>;

// ---------- Common application answers ----------

const optionalText = (max: number) =>
  z.string().trim().min(1).max(max).nullable().default(null);

/**
 * Saved answers to screening questions nearly every application asks. `null` means "not set": the form filler then
 * hands the question to the human instead of guessing. Not EEO data. `previouslyEmployedAtEmployer`
 * is one answer for every employer: a user who has worked at one company they apply to should leave it "Not set" and
 * answer that question themselves.
 */
export const commonAnswersSchema = z.object({
  authorizedToWorkUS: z.boolean().nullable().default(null),
  needsSponsorshipNow: z.boolean().nullable().default(null),
  needsSponsorshipFuture: z.boolean().nullable().default(null),
  /** Full US state or Canadian province name (see src/domain/regions.ts). */
  residenceState: optionalText(60),
  /** e.g. "LinkedIn", "Job board", "Company website". */
  referralSource: optionalText(80),
  /** Free text, e.g. "he/him". */
  pronouns: optionalText(40),
  /** "Have you previously worked at the company you're applying to?" Null = not set (a human answers). */
  previouslyEmployedAtEmployer: z.boolean().nullable().default(null),
  /** "Willing to work in the office?" Answers office-attendance questions, never relocation ones. */
  inOfficeOk: z.enum(["remote_only", "hybrid_ok", "onsite_ok"]).nullable().default(null),
  /** Languages the user speaks, e.g. ["English", "Spanish"]; the first is the one single-choice questions get. */
  languages: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  /** "Are you 18 or older?" A yes/no only: no birth date is ever stored. */
  is18OrOlder: z.boolean().nullable().default(null),
  /** e.g. "Python"; answers "preferred coding language" questions. */
  preferredCodingLanguage: optionalText(40),
  /** A pending offer or recruiting-process deadline. Null = not set (a human answers). */
  offerDeadline: z
    .object({ hasDeadline: z.boolean(), date: z.string().date().optional(), note: z.string().trim().max(200).optional() })
    .nullable()
    .default(null),
  /** Preferred office cities (or "Remote"), best first. */
  locationPreferences: z.array(z.string().trim().min(1).max(60)).max(5).default([]),
  /** May further office choices be filled with any remaining office? */
  openToAnyLocation: z.boolean().default(false),
  /** Kinds of engineering work, best first, e.g. ["Full-stack", "Backend"]. */
  engineeringInterests: z.array(z.string().trim().min(1).max(40)).max(6).default([]),
  // Compliance attestations: set only by the user, never inferred, never answered by the model.
  /** A government official now or in the past 5 years. */
  governmentOfficial: z.boolean().nullable().default(null),
  relativeOfGovernmentOfficial: z.boolean().nullable().default(null),
  /** The user or a close relative has a role or financial interest in a competitor, customer or vendor. */
  conflictOfInterest: z.boolean().nullable().default(null),
  referredBySeniorLeader: z.boolean().nullable().default(null),
  aiToolsUsage: z.enum(AI_USAGE_LEVELS).nullable().default(null),
  // Agreements the user has opted to have made for them; all off until they say so.
  autoAcknowledge: z.boolean().default(false),
  autoAcceptArbitration: z.boolean().default(false),
  eSignatureName: optionalText(120),
  autoESign: z.boolean().default(false),
  // One-time screening answers, used by rules only (domain/saved-screening.ts): never sent to the AI or logged.
  usCitizen: z.boolean().nullable().default(null),
  citizenshipCountries: z.array(z.string().refine((c) => COUNTRIES.includes(c), "Choose a country from the list")).max(3).default([]),
  /** Became a permanent resident of another country after the most recent citizenship. */
  residencyAfterCitizenship: z.boolean().nullable().default(null),
  /** Ever held H-1B status or had a petition approved. */
  heldH1B: z.boolean().nullable().default(null),
  /** Bound by a non-compete or similar agreement. */
  nonCompete: z.boolean().nullable().default(null),
  /** Opt-in: consider me for future openings / talent community. */
  futureOpportunities: z.boolean().nullable().default(null),
  /** "I only apply through ApplyOS". */
  noOutsideApplications: z.boolean().nullable().default(null),
});
export type CommonAnswers = z.infer<typeof commonAnswersSchema>;
export const EMPTY_COMMON_ANSWERS: CommonAnswers = commonAnswersSchema.parse({});

// ---------- Setup answers ("Never ask me again", /setup) ----------

export const CLEARANCE_LEVELS = ["none", "public_trust", "secret", "top_secret", "ts_sci"] as const;
export const EDUCATION_LEVELS = ["high_school", "associate", "bachelor", "master", "doctorate"] as const;
export const TRAVEL_PERCENTS = [0, 10, 25, 50, 75, 100] as const;

/** Where a past employer is and why the user left (domain/employer-details.ts). `key` names the job. */
export const employerDetailsSchema = z.object({
  key: z.string().min(1).max(200),
  addressLine1: z.string().trim().max(120).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(60).optional(),
  zip: z.string().trim().max(20).optional(),
  county: z.string().trim().max(60).optional(),
  country: z.string().trim().max(60).optional(),
  reasonForLeaving: z.string().trim().max(300).optional(),
});
export type EmployerDetails = z.infer<typeof employerDetailsSchema> & { addressLine2?: string };
export const MAX_EMPLOYERS = 40;

const flag = z.boolean().nullable().default(null);
const link = z.string().trim().url().regex(/^https:\/\//i).max(200).nullable().default(null);

/**
 * Facts only /setup asks for, kept apart from the profile form (which replaces the whole profile on save). `null` = not
 * set, which is never the same as "No". Never an ID number, birth date, health, criminal or salary history.
 */
export const setupFactsSchema = z.object({
  preferredName: optionalText(60),
  travelPercent: z.union([z.literal(0), z.literal(10), z.literal(25), z.literal(50), z.literal(75), z.literal(100)]).nullable().default(null),
  nightShifts: flag,
  weekends: flag,
  holidays: flag,
  overtime: flag,
  onCall: flag,
  driversLicense: flag,
  reliableTransport: flag,
  reliableInternet: flag,
  needsRelocationAssistance: flag,
  openToContract: flag,
  openToPartTime: flag,
  openToInternship: flag,
  currentlyEmployed: flag,
  contactCurrentEmployer: flag,
  currentlyEnrolled: flag,
  relativesAtEmployers: flag,
  /** Civilian work for the U.S. government. */
  workedForGovernment: flag,
  /** Debarred or suspended from government contracting. */
  debarred: flag,
  /** Other paid work kept after starting. */
  otherPaidWork: flag,
  livedInUsThreeOfFive: flag,
  /** May employers text about an application? */
  textsOk: flag,
  /** Household or immediate family at a trading firm, hedge fund or brokerage. */
  relativeAtFinancialFirm: flag,
  /** Picked when the saved referral source is not on a form's list. */
  referralSecondChoice: optionalText(80),
  employers: z.array(employerDetailsSchema).max(MAX_EMPLOYERS).default([]),
  highestCompletedEducation: z.enum(EDUCATION_LEVELS).nullable().default(null),
  certifications: z.array(z.string().trim().min(1).max(80)).max(20).default([]),
  /** Years of work or internship experience with a technology the user typed; 0 = none, 0.5 = under a year. */
  technologies: z.array(z.object({ name: z.string().trim().min(1).max(40), years: z.number().min(0).max(40) })).max(30).default([]),
  /** Ever led a project, at work, at school or alone. */
  ledProject: flag,
  /** How the user rates themselves in something, 1 to 5 (domain/named-questions.ts). */
  ratings: z.array(z.object({ name: z.string().trim().min(1).max(40), level: z.number().int().min(1).max(5) })).max(30).default([]),
  /** Any experience in an industry, by its name in domain/named-questions.ts. */
  industries: z.array(z.object({ name: z.string().trim().min(1).max(40), yes: z.boolean() })).max(30).default([]),
  /** Whether the user could start in a named month (YYYY-MM). */
  startMonths: z.array(z.object({ month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/), fullTime: z.boolean(), yes: z.boolean() })).max(24).default([]),
  linkedinUrl: link,
  githubUrl: link,
  portfolioUrl: link,
  /** "I don't have one": the user has no portfolio or website. Never set beside a saved portfolio link. */
  noPortfolio: flag,
});
export type SetupFacts = z.infer<typeof setupFactsSchema>;
export const EMPTY_SETUP_FACTS: SetupFacts = setupFactsSchema.parse({});

/** Private screening answers: encrypted at rest (lib/setup-crypto.ts), rules only. */
export const setupPrivateSchema = z.object({
  clearanceLevel: z.enum(CLEARANCE_LEVELS).nullable().default(null),
  addressLine1: z.string().trim().max(120).nullable().optional(),
  addressLine2: z.string().trim().max(120).nullable().optional(),
  county: z.string().trim().max(60).nullable().optional(),
});
export type SetupPrivate = z.infer<typeof setupPrivateSchema>;

/** When each permission on /setup/permissions was last switched, stamped by the server. */
const grantSchema = z.object({ on: z.boolean(), at: z.string().datetime() });
export const permissionGrantsSchema = z.object({
  terms: grantSchema.optional(),
  accuracy: grantSchema.optional(),
  esign: grantSchema.optional(),
  talent: grantSchema.optional(),
  demographics: grantSchema.optional(),
  privacyGate: grantSchema.optional(),
  arbitration: grantSchema.optional(),
});
export type PermissionGrants = z.infer<typeof permissionGrantsSchema>;

// ---------- Audit log metadata ----------

export const eventMetadataSchema = z.record(z.string(), z.unknown());
export type EventMetadata = z.infer<typeof eventMetadataSchema>;

// ---------- Encrypted EEO answers ----------

/**
 * What `candidate_profiles.eeo_defaults` holds once the user has consented and given real answers: AES-256-GCM
 * ciphertext, bound to the profile id. `.strict()` so a plaintext EeoDefaults object can never pass for an envelope.
 */
export const eeoEnvelopeSchema = z
  .object({
    v: z.literal(1),
    /** Fingerprint of the key that encrypted it, so rotation knows which key to use. */
    kid: z.string().min(1),
    iv: z.string().min(1),
    ct: z.string().min(1),
    tag: z.string().min(1),
  })
  .strict();
export type EeoEnvelope = z.infer<typeof eeoEnvelopeSchema>;

// ---------- Job search criteria ----------

const keywordList = (max: number) => z.array(z.string().trim().min(1).max(60)).max(max);

/**
 * What the user is looking for. Matching is rule-based and free (no model call). Defaults are for an entry-level
 * software search in North Carolina that also accepts remote and out-of-state roles.
 */
export const jobCriteriaSchema = z.object({
  /** A title must contain at least one of these (word match). */
  titleKeywords: keywordList(30).min(1),
  /** A title must ALSO contain one of these, so "associate" does not pull in sales or marketing roles. Empty = no check. */
  requireAnyOf: keywordList(40),
  /** A title containing any of these is dropped. */
  excludeWords: keywordList(80),
  /** Preferred cities: matches in them rank first. */
  cities: keywordList(20),
  /** Preferred states as two-letter codes: matches in them rank right after the cities. */
  states: z.array(z.string().trim().length(2).transform((v) => v.toUpperCase())).max(10),
  includeRemote: z.boolean(),
  /** Drop postings located outside the United States. */
  usOnly: z.boolean(),
  /** Drop postings that ask for more years of experience than this (the posting text is checked). */
  maxYears: z.number().int().min(0).max(15),
});
export type JobCriteria = z.infer<typeof jobCriteriaSchema>;

/**
 * Defaults are deliberately broad: a new grad wants many matches, and the guards below keep the noise out.
 * - `titleKeywords` carry the role words (the first six also feed the LinkedIn/Indeed search links, so the best queries come first), so "Backend Engineer" or "Web Developer" qualify without "software".
 * - `requireAnyOf` stops the bare early-career words ("associate", "junior") from pulling in non-engineering roles.
 * - `excludeWords` drops seniority and non-software disciplines. Bare "staff" is excluded on purpose: it also rejects
 *   "Member of Technical Staff", which is the cheaper miss for a new grad. QA, data, cloud, platform, security, SRE
 *   and devops roles are intentionally NOT excluded.
 */
export const DEFAULT_JOB_CRITERIA: JobCriteria = {
  titleKeywords: ["software engineer", "new grad", "software developer", "junior", "associate", "developer", "engineer", "swe", "programmer"],
  requireAnyOf: ["engineer", "developer", "software", "swe", "programmer", "full stack", "fullstack", "backend", "back end", "frontend", "front end", "salesforce"],
  excludeWords: [
    "senior", "sr", "staff", "principal", "lead", "manager", "director", "head", "vp", "architect", "intern", "internship", "ii", "iii", "iv",
    "mechanical", "electrical", "civil", "chemical", "biomedical", "aerospace", "structural", "industrial engineer", "hardware engineer", "firmware engineer",
    "sales engineer", "solutions engineer", "field engineer", "account executive", "recruiter", "technician",
  ],
  cities: ["Wilmington", "Raleigh", "Cary", "Charlotte"],
  states: ["NC"],
  includeRemote: true,
  usOnly: true,
  maxYears: 1,
};
