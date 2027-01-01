/**
 * What /setup saves. Every function is scoped by `userId`, which must come from verifySession() or the application's
 * owner. Writes into the profile merge one key under the profile row lock and bump `profile_version`, so a profile form
 * that was open meanwhile is refused instead of overwriting them.
 */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { listUnlinkedLabels } from "@/db/question-bank";
import { candidateProfiles, learnedAnswers, questionBank, setupAnswers } from "@/db/schema";
import {
  applicationPreferencesSchema,
  commonAnswersSchema,
  employerDetailsSchema,
  MAX_EMPLOYERS,
  EMPTY_SETUP_FACTS,
  permissionGrantsSchema,
  resumeDataSchema,
  setupFactsSchema,
  setupPrivateSchema,
  type ApplicationPreferences,
  type CommonAnswers,
  type PermissionGrants,
  type SetupFacts,
  type SetupPrivate,
} from "@/db/types";
import type { SetupInput } from "@/domain/candidate-answers";
import { employerKey } from "@/domain/employer-details";
import { exactOptionIndex, learnableValues, learnedValueSchema } from "@/domain/learned-answers";
import type { PermissionKey } from "@/domain/permissions";
import { bankAnswerKind } from "@/domain/question-bank";
import type { NamedQuestion } from "@/domain/named-questions";
import { catalogEntry, parseSetupAnswer, profileLink, type SetupSources } from "@/domain/setup-catalog";
import { withNamed } from "@/domain/setup-questions";
import type { EeoKeyring } from "@/lib/eeo-crypto";
import { decryptSetup, encryptSetup, setupEnvelopeSchema } from "@/lib/setup-crypto";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export interface SetupRecord {
  facts: SetupFacts;
  private: SetupPrivate;
  grants: PermissionGrants;
  profileVersion: number;
  /** A private answer is stored that the configured key cannot read. */
  unreadable: boolean;
}

export async function getSetupRecord(db: Db, userId: string, keyring: EeoKeyring | null): Promise<SetupRecord> {
  const [row] = await db.select().from(setupAnswers).where(eq(setupAnswers.userId, userId)).limit(1);
  const sealed = setupEnvelopeSchema.safeParse(row?.sealed);
  const secret = sealed.success ? decryptSetup(sealed.data, userId, keyring) : null;
  return {
    facts: setupFactsSchema.safeParse(row?.facts ?? {}).data ?? EMPTY_SETUP_FACTS,
    private: secret ?? { clearanceLevel: null },
    grants: permissionGrantsSchema.safeParse(row?.grants ?? {}).data ?? {},
    profileVersion: row?.profileVersion ?? 0,
    unreadable: sealed.success && secret === null,
  };
}

/** What the worker and the forecasts add to CandidateAnswers. */
export async function loadSetupInput(db: Db, userId: string, keyring: EeoKeyring | null): Promise<SetupInput> {
  const record = await getSetupRecord(db, userId, keyring);
  return { facts: record.facts, private: record.private, grants: record.grants, unlinked: await listUnlinkedLabels(db, userId) };
}

const defaultProfile = (userId: string) => and(eq(candidateProfiles.userId, userId), eq(candidateProfiles.isDefault, true));

export interface SetupView extends SetupRecord {
  hasProfile: boolean;
  sources: SetupSources;
}

export async function loadSetupView(db: Db, userId: string, keyring: EeoKeyring | null): Promise<SetupView> {
  const record = await getSetupRecord(db, userId, keyring);
  // Explicit columns: EEO answers are never read here.
  const [profile] = await db
    .select({ resumeData: candidateProfiles.resumeData, preferences: candidateProfiles.preferences, commonAnswers: candidateProfiles.commonAnswers })
    .from(candidateProfiles)
    .where(defaultProfile(userId))
    .limit(1);
  return {
    ...record,
    hasProfile: profile !== undefined,
    sources: {
      resume: resumeDataSchema.safeParse(profile?.resumeData).data ?? null,
      preferences: applicationPreferencesSchema.safeParse(profile?.preferences).data ?? {},
      common: commonAnswersSchema.safeParse(profile?.commonAnswers).data ?? null,
      facts: record.facts,
      private: record.private,
    },
  };
}

/** The user's setup row, created if missing, locked for this transaction. */
async function lockSetup(tx: Tx, userId: string) {
  await tx.insert(setupAnswers).values({ userId }).onConflictDoNothing();
  const [row] = await tx.select().from(setupAnswers).where(eq(setupAnswers.userId, userId)).for("update");
  if (!row) throw new Error("setup row missing");
  return row;
}

/** Locks the default profile, applies `change` to its saved answers and marks open profile forms stale. */
async function mergeProfile(
  tx: Tx,
  userId: string,
  change: (current: { common: CommonAnswers; preferences: ApplicationPreferences }) => { common?: CommonAnswers; preferences?: ApplicationPreferences },
): Promise<boolean> {
  const [profile] = await tx
    .select({ id: candidateProfiles.id, preferences: candidateProfiles.preferences, commonAnswers: candidateProfiles.commonAnswers })
    .from(candidateProfiles)
    .where(defaultProfile(userId))
    .for("update")
    .limit(1);
  if (!profile) return false;
  const next = change({
    common: commonAnswersSchema.parse(profile.commonAnswers),
    preferences: applicationPreferencesSchema.parse(profile.preferences),
  });
  await tx
    .update(candidateProfiles)
    .set({
      ...(next.common ? { commonAnswers: commonAnswersSchema.parse(next.common) } : {}),
      ...(next.preferences ? { preferences: applicationPreferencesSchema.parse(next.preferences) } : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(candidateProfiles.id, profile.id), eq(candidateProfiles.userId, userId)));
  await lockSetup(tx, userId);
  await tx.update(setupAnswers).set({ profileVersion: sql`${setupAnswers.profileVersion} + 1` }).where(eq(setupAnswers.userId, userId));
  return true;
}

const EMPTY_COMMON = commonAnswersSchema.parse({});

export type SaveResult = { ok: true } | { ok: false; error: string };

const NO_PROFILE: SaveResult = { ok: false, error: "Add your name and email to your profile first." };

/** Saves one /setup answer. An empty value sets it back to unset. */
export async function saveSetupAnswer(db: Db, userId: string, id: string, posted: readonly string[], keyring: EeoKeyring | null): Promise<SaveResult> {
  const entry = catalogEntry(id);
  if (!entry) return { ok: false, error: "That question doesn't exist." };
  // The portfolio question's two one-tap choices. Neither word is a link, so nothing typed can be mistaken for one.
  const tap = id === "portfolioUrl" && posted.length === 1 ? posted[0] : undefined;
  const none = tap === "none";
  let typed = posted;
  if (none) typed = [];
  else if (tap === "github") {
    // The link is read here, never taken from the browser.
    const { sources } = await loadSetupView(db, userId, keyring);
    const github = profileLink("githubUrl", sources.resume) ?? sources.facts.githubUrl;
    if (!github) return { ok: false, error: "Your profile has no GitHub link." };
    typed = [github];
  }
  const parsed = parseSetupAnswer(entry, typed);
  if (!parsed.ok) return parsed;
  const value = parsed.value;

  if (entry.store === "private") {
    if (!keyring) return { ok: false, error: "This answer can't be saved: encryption isn't set up on this server." };
    await db.transaction(async (tx) => {
      const row = await lockSetup(tx, userId);
      // One envelope holds every private answer: keep the others. One no key can read is replaced.
      const envelope = setupEnvelopeSchema.safeParse(row.sealed);
      const before = (envelope.success ? decryptSetup(envelope.data, userId, keyring) : null) ?? { clearanceLevel: null };
      const next = setupPrivateSchema.parse({ ...before, [id]: value ?? null });
      const sealed = Object.values(next).every((v) => v === null) ? null : encryptSetup(next, userId, keyring);
      await tx.update(setupAnswers).set({ sealed, updatedAt: new Date() }).where(eq(setupAnswers.userId, userId));
    });
    return { ok: true };
  }

  if (entry.store === "facts") {
    await db.transaction(async (tx) => {
      const row = await lockSetup(tx, userId);
      const facts = setupFactsSchema.safeParse(row.facts).data ?? EMPTY_SETUP_FACTS;
      const empty = (EMPTY_SETUP_FACTS as Record<string, unknown>)[id];
      await tx
        .update(setupAnswers)
        .set({ facts: setupFactsSchema.parse({ ...facts, [id]: value ?? empty, ...(id === "portfolioUrl" ? { noPortfolio: none || null } : {}) }), updatedAt: new Date() })
        .where(eq(setupAnswers.userId, userId));
    });
    return { ok: true };
  }

  const saved = await db.transaction((tx) =>
    mergeProfile(tx, userId, ({ common, preferences }) => {
      if (entry.store === "common") {
        const unset = (EMPTY_COMMON as Record<string, unknown>)[id];
        // "Only through ApplyOS": No is the same as never set.
        return { common: { ...common, [id]: id === "noOutsideApplications" && value !== true ? null : (value ?? unset) } };
      }
      const next: Record<string, unknown> = { ...preferences };
      const key = id === "salaryMin" ? "salaryExpectation" : id;
      if (value === undefined) delete next[key];
      else next[key] = id === "salaryMin" ? { min: value, currency: preferences.salaryExpectation?.currency ?? "USD" } : value;
      return { preferences: next as ApplicationPreferences };
    }),
  );
  return saved ? { ok: true } : NO_PROFILE;
}

/** Saves the answer about one named skill, industry or month (domain/named-questions.ts); the others stay as they are. */
export async function saveNamedFact(db: Db, userId: string, question: NamedQuestion, posted: string): Promise<SaveResult> {
  return db.transaction(async (tx): Promise<SaveResult> => {
    const row = await lockSetup(tx, userId);
    const next = setupFactsSchema.safeParse(withNamed(question, posted, setupFactsSchema.safeParse(row.facts).data ?? EMPTY_SETUP_FACTS));
    if (!next.success) return { ok: false, error: "Not saved: check the answer, or remove some on Setup." };
    await tx.update(setupAnswers).set({ facts: next.data, updatedAt: new Date() }).where(eq(setupAnswers.userId, userId));
    return { ok: true };
  });
}

/**
 * Writes one fact into the default profile's resume data (GPA, a school date, the ZIP code), under the profile row lock,
 * and marks open profile forms stale. False when there is no profile or no such school.
 */
export async function saveResumeFact(
  db: Db,
  userId: string,
  fact: { field: "gpa" | "degree" | "startDate" | "endDate"; education: number; value: string } | { field: "postalCode"; value: string },
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [profile] = await tx.select({ id: candidateProfiles.id, resumeData: candidateProfiles.resumeData }).from(candidateProfiles).where(defaultProfile(userId)).for("update").limit(1);
    if (!profile) return false;
    const resume = resumeDataSchema.parse(profile.resumeData);
    if (fact.field === "postalCode") resume.basics.location.postalCode = fact.value;
    else {
      const school = resume.education[fact.education];
      if (!school) return false;
      school[fact.field] = fact.value;
    }
    await tx.update(candidateProfiles).set({ resumeData: resumeDataSchema.parse(resume), updatedAt: new Date() }).where(and(eq(candidateProfiles.id, profile.id), eq(candidateProfiles.userId, userId)));
    await lockSetup(tx, userId);
    await tx.update(setupAnswers).set({ profileVersion: sql`${setupAnswers.profileVersion} + 1` }).where(eq(setupAnswers.userId, userId));
    return true;
  });
}

const EMPLOYER_INPUTS = ["addressLine1", "city", "state", "zip", "county", "country", "reasonForLeaving"] as const;

/**
 * Saves where one past employer is, for a job that is on the default profile. All empty (the pre-filled country aside)
 * removes it. Details of jobs no longer on the profile are dropped here.
 */
export async function saveEmployerDetails(db: Db, userId: string, key: string, posted: Readonly<Record<string, string>>): Promise<SaveResult> {
  const typed = Object.fromEntries(EMPLOYER_INPUTS.flatMap((f) => (posted[f]?.trim() ? [[f, posted[f].trim()]] : [])));
  const entry = employerDetailsSchema.safeParse({ ...typed, key });
  if (!entry.success) return { ok: false, error: "That is too long." };
  const empty = Object.keys(typed).every((f) => f === "country" && typed[f] === "United States");
  return db.transaction(async (tx): Promise<SaveResult> => {
    const [profile] = await tx.select({ resumeData: candidateProfiles.resumeData }).from(candidateProfiles).where(defaultProfile(userId)).limit(1);
    if (!profile) return NO_PROFILE;
    const jobs = new Set((resumeDataSchema.safeParse(profile.resumeData).data?.work ?? []).map(employerKey));
    if (!jobs.has(key)) return { ok: false, error: "That job is no longer on your profile." };
    const row = await lockSetup(tx, userId);
    const facts = setupFactsSchema.safeParse(row.facts).data ?? EMPTY_SETUP_FACTS;
    const others = facts.employers.filter((e) => e.key !== key && jobs.has(e.key));
    const employers = (empty ? others : [...others, entry.data]).slice(0, MAX_EMPLOYERS);
    await tx.update(setupAnswers).set({ facts: setupFactsSchema.parse({ ...facts, employers }), updatedAt: new Date() }).where(eq(setupAnswers.userId, userId));
    return { ok: true };
  });
}

/**
 * Switches one permission. The server stamps the time. `terms` and `accuracy` used to be one profile box, so changing
 * either records both as they stand and leaves that box ticked only while both are on.
 */
export async function setPermission(
  db: Db,
  userId: string,
  key: PermissionKey,
  on: boolean,
  options: { name?: string; now?: Date } = {},
): Promise<SaveResult> {
  const at = (options.now ?? new Date()).toISOString();
  return db.transaction(async (tx): Promise<SaveResult> => {
    // Profile first, then setup: the same order the profile save takes them.
    const [profile] = await tx.select({ common: candidateProfiles.commonAnswers }).from(candidateProfiles).where(defaultProfile(userId)).for("update").limit(1);
    if (!profile) return NO_PROFILE;
    const common = commonAnswersSchema.parse(profile.common);
    const row = await lockSetup(tx, userId);
    const grants = permissionGrantsSchema.safeParse(row.grants).data ?? {};
    const name = options.name?.trim() || common.eSignatureName;
    if (key === "esign" && on && !name) return { ok: false, error: "Type your name as you sign it first." };

    const next: PermissionGrants = { ...grants, [key]: { on, at } };
    let change: Partial<CommonAnswers> | null = null;
    if (key === "terms" || key === "accuracy") {
      const other = key === "terms" ? "accuracy" : "terms";
      const otherOn = grants[other]?.on ?? common.autoAcknowledge;
      next[other] = grants[other] ?? { on: otherOn, at };
      change = { autoAcknowledge: on && otherOn };
    } else if (key === "esign") {
      change = { autoESign: on, eSignatureName: name?.slice(0, 120) ?? null };
    } else if (key === "arbitration") {
      change = { autoAcceptArbitration: on };
    } else if (key === "talent") {
      // Off means unasked, not "No": a saved "No" from the profile stays.
      change = { futureOpportunities: on ? true : common.futureOpportunities === false ? false : null };
    }
    // `demographics` and `privacyGate` live in the grants alone.
    if (change) await mergeProfile(tx, userId, ({ common: current }) => ({ common: { ...current, ...change } }));
    await tx.update(setupAnswers).set({ grants: permissionGrantsSchema.parse(next), updatedAt: new Date() }).where(eq(setupAnswers.userId, userId));
    return { ok: true };
  });
}

export class StaleProfileError extends Error {
  constructor() {
    super("The profile changed on /setup since this form was opened");
    this.name = "StaleProfileError";
  }
}

/**
 * Called inside the profile save, after its row lock. Refuses a form older than the last /setup write, and forgets the
 * dates (and the split) of any permission the form itself changed: the box is then the newest word.
 */
export async function guardProfileSave(tx: Tx, userId: string, before: CommonAnswers | null, after: CommonAnswers, expectedVersion: number | undefined): Promise<void> {
  const [row] = await tx.select().from(setupAnswers).where(eq(setupAnswers.userId, userId)).for("update");
  if (expectedVersion !== undefined && expectedVersion !== (row?.profileVersion ?? 0)) throw new StaleProfileError();
  if (!row || !before) return;
  const grants = permissionGrantsSchema.safeParse(row.grants).data ?? {};
  const changed: PermissionKey[] = [];
  if (before.autoAcknowledge !== after.autoAcknowledge) changed.push("terms", "accuracy");
  if (before.autoESign !== after.autoESign) changed.push("esign");
  if (before.autoAcceptArbitration !== after.autoAcceptArbitration) changed.push("arbitration");
  if (before.futureOpportunities !== after.futureOpportunities) changed.push("talent");
  if (changed.length === 0) return;
  for (const key of changed) delete grants[key];
  await tx.update(setupAnswers).set({ grants }).where(eq(setupAnswers.userId, userId));
}

/** Moves private answers still on a previous key to the current one (pnpm db:encrypt-eeo). Counts only. */
export async function reencryptSetupAnswers(db: Db, keyring: EeoKeyring, options: { dryRun?: boolean } = {}): Promise<{ rotated: number; failed: number }> {
  const report = { rotated: 0, failed: 0 };
  for (const { userId } of await db.select({ userId: setupAnswers.userId }).from(setupAnswers)) {
    await db.transaction(async (tx) => {
      const [row] = await tx.select({ sealed: setupAnswers.sealed }).from(setupAnswers).where(eq(setupAnswers.userId, userId)).for("update");
      const sealed = setupEnvelopeSchema.safeParse(row?.sealed);
      if (!sealed.success || sealed.data.kid === keyring.current.id) return;
      const value = decryptSetup(sealed.data, userId, keyring);
      if (!value) {
        report.failed += 1;
        return;
      }
      if (!options.dryRun) await tx.update(setupAnswers).set({ sealed: encryptSetup(value, userId, keyring) }).where(eq(setupAnswers.userId, userId));
      report.rotated += 1;
    });
  }
  return report;
}

/** An answer to a new question from the user's runs, saved as a learned answer (same rules as capture). */
export async function saveBankAnswer(db: Db, userId: string, bankId: string, value: string): Promise<SaveResult> {
  const [row] = await db.select().from(questionBank).where(and(eq(questionBank.id, bankId), eq(questionBank.userId, userId))).limit(1);
  const kind = row ? bankAnswerKind(row) : null;
  if (!row || !kind) return { ok: false, error: "You answer this one on the form." };
  const values = learnableValues([value], kind);
  if (!values) return { ok: false, error: "Leave out contact details and keep it short." };
  if (row.options.length > 0 && exactOptionIndex(row.options, values[0] ?? "") === null) return { ok: false, error: "Choose one of the options." };
  const answer = learnedValueSchema.parse({ values });
  await db
    .insert(learnedAnswers)
    .values({ userId, label: row.label, labelKey: row.labelKey, kind, answer, optionsSeen: row.options.length > 0 ? row.options : null })
    .onConflictDoUpdate({
      target: [learnedAnswers.userId, learnedAnswers.labelKey, learnedAnswers.kind],
      set: { answer, updatedAt: new Date() },
    });
  return { ok: true };
}
