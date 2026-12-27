import { and, eq } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { candidateProfiles, setupAnswers } from "@/db/schema";
import { guardProfileSave } from "@/db/setup-answers";
import {
  applicationPreferencesSchema,
  commonAnswersSchema,
  resumeDataSchema,
  type ApplicationPreferences,
  type CommonAnswers,
  EEO_ALL_DECLINE,
  type EeoDefaults,
  type ResumeData,
} from "@/db/types";
import { resolveEeo, type ParsedProfile } from "@/domain/profile-form";
import { loadEeoKeyring, type EeoKeyring } from "@/lib/eeo-crypto";
import { prepareStoredEeo, tryReadStoredEeo } from "./eeo-storage";

export interface EditableProfile {
  id: string;
  resumeData: ResumeData;
  preferences: ApplicationPreferences;
  commonAnswers: CommonAnswers;
  eeoDefaults: EeoDefaults;
  /** The saved EEO answers could not be read (lost or changed key). They are shown as all DECLINE until re-entered. */
  eeoUnreadable: boolean;
  baseResumeKey: string | null;
  /** How often /setup has written into this profile (the form posts it back). */
  setupVersion: number;
}

/** `keyring` defaults to the one configured in the environment (EEO_ENCRYPTION_KEY); tests pass their own. */
export interface EeoKeyOptions {
  keyring?: EeoKeyring | null;
}

export interface SaveProfileOptions extends EeoKeyOptions {
  /** The /setup write counter the form was rendered with; a different one now refuses the save. */
  setupVersion?: number;
}

/** Load the user's default profile for the editor. Explicit columns; always scoped to the owner. */
export async function getDefaultProfile(db: Db, userId: string, options: EeoKeyOptions = {}): Promise<EditableProfile | null> {
  const [row] = await db
    .select({
      id: candidateProfiles.id,
      resumeData: candidateProfiles.resumeData,
      preferences: candidateProfiles.preferences,
      commonAnswers: candidateProfiles.commonAnswers,
      eeoDefaults: candidateProfiles.eeoDefaults,
      baseResumeKey: candidateProfiles.baseResumeKey,
    })
    .from(candidateProfiles)
    .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
    .limit(1);
  if (!row) return null;
  const eeo = tryReadStoredEeo(row.eeoDefaults, row.id, options.keyring === undefined ? loadEeoKeyring() : options.keyring);
  // jsonb is untyped at runtime: re-validate on the way out so the UI never renders a malformed row.
  return {
    id: row.id,
    resumeData: resumeDataSchema.parse(row.resumeData),
    preferences: applicationPreferencesSchema.parse(row.preferences),
    commonAnswers: commonAnswersSchema.parse(row.commonAnswers),
    eeoDefaults: eeo.ok ? eeo.eeo : EEO_ALL_DECLINE,
    eeoUnreadable: !eeo.ok,
    baseResumeKey: row.baseResumeKey,
    setupVersion: (await db.select({ v: setupAnswers.profileVersion }).from(setupAnswers).where(eq(setupAnswers.userId, userId)).limit(1))[0]?.v ?? 0,
  };
}

/** Create or update the user's default profile. Consent time is decided on the server. */
export async function saveDefaultProfile(
  db: Db,
  userId: string,
  parsed: ParsedProfile,
  now: Date = new Date(),
  options: SaveProfileOptions = {},
): Promise<{ id: string }> {
  const keyring = options.keyring === undefined ? loadEeoKeyring() : options.keyring;
  const resumeData = resumeDataSchema.parse(parsed.resumeData);
  const preferences = applicationPreferencesSchema.parse(parsed.preferences);
  const commonAnswers = commonAnswersSchema.parse(parsed.commonAnswers);

  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({ id: candidateProfiles.id, eeoDefaults: candidateProfiles.eeoDefaults, commonAnswers: candidateProfiles.commonAnswers })
      .from(candidateProfiles)
      .where(and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true)))
      .for("update")
      .limit(1);

    await guardProfileSave(tx, userId, commonAnswersSchema.safeParse(existing?.commonAnswers).data ?? null, commonAnswers, options.setupVersion);

    // The old consent time is only needed to keep it when consent continues. Withdrawing never needs the key, and
    // answers that can no longer be read are simply replaced (consent is then stamped again).
    const previous = parsed.eeo.consent && existing ? tryReadStoredEeo(existing.eeoDefaults, existing.id, keyring) : null;
    const eeoAnswers = resolveEeo(parsed.eeo, previous?.ok ? { consentedAt: previous.eeo.consentedAt } : null, now);

    if (existing) {
      await tx
        .update(candidateProfiles)
        .set({ resumeData, preferences, commonAnswers, eeoDefaults: prepareStoredEeo(eeoAnswers, existing.id, keyring), updatedAt: now })
        .where(and(eq(candidateProfiles.id, existing.id), eq(candidateProfiles.userId, userId)));
      return { id: existing.id };
    }
    const id = crypto.randomUUID(); // chosen here because the ciphertext is bound to the profile id
    const [created] = await tx
      .insert(candidateProfiles)
      .values({ id, userId, isDefault: true, resumeData, preferences, commonAnswers, eeoDefaults: prepareStoredEeo(eeoAnswers, id, keyring) })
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
