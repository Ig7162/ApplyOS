import { z } from "zod";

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
