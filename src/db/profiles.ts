import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { candidateProfiles } from "@/db/schema";
import {
  applicationPreferencesSchema,
  eeoDefaultsSchema,
  resumeDataSchema,
  type ApplicationPreferences,
  type EeoDefaults,
  type ResumeData,
} from "@/db/types";
import { resolveEeo, type ParsedProfile } from "@/domain/profile-form";

export interface EditableProfile {
  id: string;
  resumeData: ResumeData;
  preferences: ApplicationPreferences;
  eeoDefaults: EeoDefaults;
  baseResumeKey: string | null;
}

/** Load the user's default profile for the editor. Explicit columns; always scoped to the owner. */
export async function getDefaultProfile(db: Db, userId: string): Promise<EditableProfile | null> {
  const [row] = await db
    .select({
      id: candidateProfiles.id,
      resumeData: candidateProfiles.resumeData,
      preferences: candidateProfiles.preferences,
      eeoDefaults: candidateProfiles.eeoDefaults,
      baseResumeKey: candidateProfiles.baseResumeKey,
    })
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  if (!row) return null;
  // jsonb is untyped at runtime: re-validate on the way out so the UI never renders a malformed row.
  return {
    id: row.id,
    resumeData: resumeDataSchema.parse(row.resumeData),
    preferences: applicationPreferencesSchema.parse(row.preferences),
    eeoDefaults: eeoDefaultsSchema.parse(row.eeoDefaults),
    baseResumeKey: row.baseResumeKey,
  };
}

/** Create or update the user's default profile. Consent time is decided on the server. */
export async function saveDefaultProfile(
  db: Db,
  userId: string,
  parsed: ParsedProfile,
  now: Date = new Date(),
): Promise<{ id: string }> {
  const resumeData = resumeDataSchema.parse(parsed.resumeData);
  const preferences = applicationPreferencesSchema.parse(parsed.preferences);

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: candidateProfiles.id, eeoDefaults: candidateProfiles.eeoDefaults })
      .from(candidateProfiles)
      .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
      .for("update")
      .limit(1);

    const eeoDefaults = resolveEeo(
      parsed.eeo,
      existing ? { consentedAt: eeoDefaultsSchema.parse(existing.eeoDefaults).consentedAt } : null,
      now,
    );

    if (existing) {
      await tx
        .update(candidateProfiles)
        .set({ resumeData, preferences, eeoDefaults, updatedAt: now })
        .where(and(eq(candidateProfiles.id, existing.id), eq(candidateProfiles.userId, userId)));
      return { id: existing.id };
    }
    const [created] = await tx
      .insert(candidateProfiles)
      .values({ userId, isDefault: true, resumeData, preferences, eeoDefaults })
      .returning({ id: candidateProfiles.id });
    return { id: created.id };
  });
}

/** Point the default profile at a new uploaded resume key. Returns the previous key so the caller can delete it. */
export async function setBaseResumeKey(
  db: Db,
  userId: string,
  key: string | null,
  now: Date = new Date(),
): Promise<{ previousKey: string | null } | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select({ id: candidateProfiles.id, baseResumeKey: candidateProfiles.baseResumeKey })
      .from(candidateProfiles)
      .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
      .for("update")
      .limit(1);
    if (!row) return null;
    await tx
      .update(candidateProfiles)
      .set({ baseResumeKey: key, updatedAt: now })
      .where(and(eq(candidateProfiles.id, row.id), eq(candidateProfiles.userId, userId)));
    return { previousKey: row.baseResumeKey };
  });
}
