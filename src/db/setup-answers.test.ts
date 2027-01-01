import { eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteOldQuestions, listBank, loadLinkedIntents, unlinkQuestion } from "@/db/question-bank";
import { getDefaultProfile, saveDefaultProfile } from "@/db/profiles";
import { candidateProfiles, setupAnswers, users } from "@/db/schema";
import { getSetupRecord, loadSetupInput, saveSetupAnswer, setPermission, StaleProfileError } from "@/db/setup-answers";
import { commonAnswersSchema, eeoDefaultsSchema, resumeDataSchema, EEO_ALL_DECLINE } from "@/db/types";
import { buildCandidateAnswers } from "@/domain/candidate-answers";
import { reportEntry } from "@/domain/fill-report";
import { mapAcknowledgment, mapField } from "@/domain/form-field-mapping";
import { permissionState } from "@/domain/permissions";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { createQuestionRecorder } from "@/worker/processors/question-recorder";

const keyring = { current: parseEeoKey("a".repeat(64)), previous: [] };
let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());

const common = async (userId: string) => {
  const [row] = await db.select({ c: candidateProfiles.commonAnswers }).from(candidateProfiles).where(eq(candidateProfiles.userId, userId));
  return commonAnswersSchema.parse(row!.c);
};
const parsed = async (userId: string) => {
  const p = (await getDefaultProfile(db, userId, { keyring }))!;
  const values = eeoDefaultsSchema.omit({ consentedAt: true }).parse(EEO_ALL_DECLINE);
  return { resumeData: p.resumeData, preferences: p.preferences, commonAnswers: p.commonAnswers, eeo: { consent: false, values } };
};
const answersFor = async (userId: string) => {
  const p = (await getDefaultProfile(db, userId, { keyring }))!;
  return buildCandidateAnswers(resumeDataSchema.parse(p.resumeData), p.preferences, p.commonAnswers, await loadSetupInput(db, userId, keyring));
};

describe("setup answers", () => {
  it("merges one profile answer without touching the others, and refuses a stale profile form", async () => {
    const { user } = await seedApplication(db);
    const before = await parsed(user.id);
    const version = (await getDefaultProfile(db, user.id, { keyring }))!.setupVersion;
    await saveSetupAnswer(db, user.id, "is18OrOlder", ["yes"], keyring);
    await saveSetupAnswer(db, user.id, "nonCompete", ["no"], keyring);
    await saveSetupAnswer(db, user.id, "noticePeriodDays", ["14"], keyring);
    expect(await common(user.id)).toMatchObject({ is18OrOlder: true, nonCompete: false, heldH1B: null });

    await expect(saveDefaultProfile(db, user.id, before, new Date(), { keyring, setupVersion: version })).rejects.toBeInstanceOf(StaleProfileError);
    expect((await common(user.id)).is18OrOlder).toBe(true);
    const now = (await getDefaultProfile(db, user.id, { keyring }))!.setupVersion;
    await saveDefaultProfile(db, user.id, await parsed(user.id), new Date(), { keyring, setupVersion: now });

    await saveSetupAnswer(db, user.id, "nonCompete", [], keyring);
    expect((await common(user.id)).nonCompete).toBeNull();
  });

  it("keeps facts apart from the profile and encrypts the private ones", async () => {
    const { user } = await seedApplication(db);
    await saveSetupAnswer(db, user.id, "weekends", ["no"], keyring);
    await saveSetupAnswer(db, user.id, "clearanceLevel", ["secret"], keyring);
    expect(await saveSetupAnswer(db, user.id, "clearanceLevel", ["secret"], null)).toMatchObject({ ok: false });
    await saveDefaultProfile(db, user.id, await parsed(user.id), new Date(), { keyring });
    const record = await getSetupRecord(db, user.id, keyring);
    expect(record.facts).toMatchObject({ weekends: false, overtime: null });
    expect(record.private.clearanceLevel).toBe("secret");
    const [row] = await db.select().from(setupAnswers).where(eq(setupAnswers.userId, user.id));
    expect(JSON.stringify(row)).not.toContain("secret\"");
    expect(await getSetupRecord(db, user.id, null)).toMatchObject({ unreadable: true, private: { clearanceLevel: null } });
  });

  it("seals the street address beside the other private answers without losing any", async () => {
    const [user] = await db.insert(users).values({ email: "address@example.com", name: "Address" }).returning();
    for (const [id, value] of [["clearanceLevel", "secret"], ["addressLine1", "12 Test Street"], ["county", "New Hanover"]] as const) {
      expect(await saveSetupAnswer(db, user!.id, id, [value], keyring)).toEqual({ ok: true });
    }
    expect((await getSetupRecord(db, user!.id, keyring)).private).toMatchObject({ clearanceLevel: "secret", addressLine1: "12 Test Street", county: "New Hanover" });
    const [row] = await db.select().from(setupAnswers).where(eq(setupAnswers.userId, user!.id));
    expect(JSON.stringify(row)).not.toContain("Test Street");
    await saveSetupAnswer(db, user!.id, "county", [], keyring);
    expect((await getSetupRecord(db, user!.id, keyring)).private).toMatchObject({ clearanceLevel: "secret", addressLine1: "12 Test Street", county: null });
  });

  it("is scoped to its owner and goes with the user", async () => {
    const a = await seedApplication(db);
    const b = await seedApplication(db);
    await saveSetupAnswer(db, a.user.id, "weekends", ["yes"], keyring);
    expect((await getSetupRecord(db, b.user.id, keyring)).facts.weekends).toBeNull();
    const c = await seedApplication(db);
    await saveSetupAnswer(db, c.user.id, "weekends", ["yes"], keyring);
    await db.delete((await import("@/db/schema")).applications).where(eq((await import("@/db/schema")).applications.userId, c.user.id));
    await db.delete(candidateProfiles).where(eq(candidateProfiles.userId, c.user.id));
    await db.delete(users).where(eq(users.id, c.user.id));
    expect(await db.select().from(setupAnswers).where(eq(setupAnswers.userId, c.user.id))).toEqual([]);
  });
});

describe("permissions", () => {
  const PRIVACY = { label: "I acknowledge the privacy notice", kind: "checkbox" as const, required: true };
  const ACCURACY = { label: "I certify the information is true and complete", kind: "checkbox" as const, required: true };
  const ARBITRATION = { label: "I agree to the arbitration agreement", kind: "checkbox" as const, required: true };
  const ticks = async (userId: string, f: typeof PRIVACY) => mapAcknowledgment(f, await answersFor(userId))?.kind === "VALUE";
  const legacy = async (userId: string, patch: Record<string, unknown>) =>
    db.update(candidateProfiles).set({ commonAnswers: commonAnswersSchema.parse(patch) }).where(eq(candidateProfiles.userId, userId));

  it("leaves an existing setting meaning exactly what it did", async () => {
    const { user } = await seedApplication(db);
    await legacy(user.id, { autoAcknowledge: true });
    expect([await ticks(user.id, PRIVACY), await ticks(user.id, ACCURACY), await ticks(user.id, ARBITRATION)]).toEqual([true, true, false]);
    expect(permissionState("terms", await common(user.id), {})).toEqual({ on: true, since: null });
    expect(permissionState("arbitration", await common(user.id), {}).on).toBe(false);
  });

  it("splits the old box without widening it", async () => {
    const { user } = await seedApplication(db);
    await legacy(user.id, { autoAcknowledge: true });
    await setPermission(db, user.id, "accuracy", false);
    expect([await ticks(user.id, PRIVACY), await ticks(user.id, ACCURACY)]).toEqual([true, false]);
    // Saving the profile with its box as it now stands (unticked) keeps the split.
    await saveDefaultProfile(db, user.id, await parsed(user.id), new Date(), { keyring });
    expect([await ticks(user.id, PRIVACY), await ticks(user.id, ACCURACY)]).toEqual([true, false]);
    // Ticking it there is the newest word: both.
    const form = await parsed(user.id);
    await saveDefaultProfile(db, user.id, { ...form, commonAnswers: { ...form.commonAnswers, autoAcknowledge: true } }, new Date(), { keyring });
    expect([await ticks(user.id, PRIVACY), await ticks(user.id, ACCURACY)]).toEqual([true, true]);
  });

  it("turns one on alone, dated by the server", async () => {
    const { user } = await seedApplication(db);
    const now = new Date("2026-12-24T12:00:00Z");
    await setPermission(db, user.id, "terms", true, { now });
    expect([await ticks(user.id, PRIVACY), await ticks(user.id, ACCURACY), await ticks(user.id, ARBITRATION)]).toEqual([true, false, false]);
    expect((await getSetupRecord(db, user.id, keyring)).grants.terms).toEqual({ on: true, at: now.toISOString() });
  });

  it("keeps arbitration its own switch in the same field", async () => {
    const { user } = await seedApplication(db);
    await setPermission(db, user.id, "arbitration", true);
    expect((await common(user.id)).autoAcceptArbitration).toBe(true);
    expect([await ticks(user.id, ARBITRATION), await ticks(user.id, PRIVACY)]).toEqual([true, false]);
    await setPermission(db, user.id, "arbitration", false);
    expect(await ticks(user.id, ARBITRATION)).toBe(false);
  });

  it("keeps the demographic consent its own switch", async () => {
    const { user } = await seedApplication(db);
    const field = { label: "By checking this box, I consent to MongoDB collecting, storing, and processing my responses to the demographic data surveys above.*", kind: "checkbox" as const, required: true };
    await setPermission(db, user.id, "terms", true);
    await setPermission(db, user.id, "accuracy", true);
    expect(await ticks(user.id, field)).toBe(false);

    const before = await common(user.id);
    const now = new Date("2026-12-25T12:00:00Z");
    expect(await setPermission(db, user.id, "demographics", true, { now })).toEqual({ ok: true });
    expect(await ticks(user.id, field)).toBe(true);
    expect(await common(user.id)).toEqual(before);
    const { grants } = await getSetupRecord(db, user.id, keyring);
    expect(grants.demographics).toEqual({ on: true, at: now.toISOString() });
    expect(permissionState("demographics", before, grants)).toEqual({ on: true, since: now.toISOString() });

    await setPermission(db, user.id, "demographics", false);
    expect(await ticks(user.id, field)).toBe(false);
  });

  it("needs a name to sign, and never ticks a blocked consent with everything on", async () => {
    const { user } = await seedApplication(db);
    expect(await setPermission(db, user.id, "esign", true)).toMatchObject({ ok: false });
    for (const key of ["terms", "accuracy", "talent", "arbitration"] as const) await setPermission(db, user.id, key, true);
    await setPermission(db, user.id, "esign", true, { name: "Sam Doe" });
    for (const label of ["I consent to a background check", "I agree to receive SMS text messages", "I agree to the non-compete agreement", "I consent to marketing emails"]) {
      expect(await ticks(user.id, { ...PRIVACY, label })).toBe(false);
    }
    await setPermission(db, user.id, "talent", false);
    expect((await common(user.id)).futureOpportunities).toBeNull();
  });
});

describe("question bank", () => {
  const entry = (label: string, over: Partial<Parameters<typeof reportEntry>[0]> = {}) =>
    reportEntry({ label, kind: "radio", required: true, outcome: "NEEDS_YOU", source: "none", options: ["Yes", "No"], ...over });
  const recorder = (userId: string) =>
    createQuestionRecorder({ db, userId, jobUrl: "https://jobs.lever.co/initech/1", log: pino({ level: "silent" }), personal: () => ["Pat Example", "pat@example.com"] });

  it("keeps wording only, skips sensitive questions, and counts each run once", async () => {
    const { user } = await seedApplication(db);
    const rec = recorder(user.id);
    const entries = [
      entry("Are you able to work weekends?"),
      entry("Favourite database?", { outcome: "FILLED", source: "you", value: "Postgres-VALUE" }),
      entry("Gender identity"),
      entry("Password"),
      entry("Enter the verification code"),
      entry("Signature", { kind: "text" }),
      entry("Is pat@example.com your email?"),
      entry("Pat, are you ready?"),
    ];
    rec.seen(entries);
    rec.seen(entries);
    await rec.settled();
    const rows = await listBank(db, user.id);
    expect(rows.map((r) => r.label).sort()).toEqual(["Are you able to work weekends?", "Favourite database?"]);
    expect(rows.every((r) => r.timesSeen === 1 && r.ats === "lever" && r.host === "jobs.lever.co")).toBe(true);
    expect(rows.find((r) => r.label.startsWith("Are you"))).toMatchObject({ catalogId: "weekends", outcome: "unanswered" });
    expect(JSON.stringify(rows)).not.toContain("Postgres-VALUE");
    const again = recorder(user.id);
    again.seen(entries);
    await again.settled();
    expect((await listBank(db, user.id)).every((r) => r.timesSeen === 2)).toBe(true);
  });

  it("remembers a linked wording and never links it again once unlinked", async () => {
    const { user } = await seedApplication(db);
    const rec = recorder(user.id);
    rec.intents.record("Would a move to our HQ work for you?", "RELOCATION");
    rec.seen([entry("Would a move to our HQ work for you?", { outcome: "FILLED", source: "saved_answer", intent: true })]);
    await rec.settled();
    expect((await loadLinkedIntents(db, user.id)).get("would a move to our hq work for you")).toBe("RELOCATION");
    const [row] = await listBank(db, user.id);
    expect(row!.catalogId).toBe("willingToRelocate");

    const other = await seedApplication(db);
    expect(await unlinkQuestion(db, other.user.id, row!.id)).toBe(false);
    expect(await unlinkQuestion(db, user.id, row!.id)).toBe(true);
    const next = recorder(user.id);
    await next.load();
    expect(next.intents.get("Would a move to our HQ work for you?")).toBe("NONE");
    next.intents.record("Would a move to our HQ work for you?", "RELOCATION");
    next.seen([entry("Would a move to our HQ work for you?")]);
    await next.settled();
    expect((await listBank(db, user.id))[0]).toMatchObject({ notSame: true, catalogId: null, intent: null });

    // The mapper leaves it to the user too.
    const input = await loadSetupInput(db, user.id, keyring);
    const a = { ...(await answersFor(user.id)), willingToRelocate: true, unlinked: input.unlinked };
    expect(mapField({ key: "k", label: "Would a move to our HQ work for you?", kind: "radio", required: true, options: ["Yes", "No"] }, a)).toMatchObject({ kind: "NEEDS_HUMAN" });
  });

  it("forgets questions unseen for 180 days", async () => {
    const { user } = await seedApplication(db);
    const rec = recorder(user.id);
    rec.seen([entry("Favourite editor?")]);
    await rec.settled();
    await deleteOldQuestions(db, new Date(Date.now() + 179 * 86_400_000));
    expect(await listBank(db, user.id)).toHaveLength(1);
    await deleteOldQuestions(db, new Date(Date.now() + 181 * 86_400_000));
    expect(await listBank(db, user.id)).toHaveLength(0);
  });
});

describe("the portfolio question's one-tap choices", () => {
  const facts = async (userId: string) => (await getSetupRecord(db, userId, keyring)).facts;

  it("saves that there is none, and a link replaces that", async () => {
    const { user } = await seedApplication(db);
    expect(await saveSetupAnswer(db, user.id, "portfolioUrl", ["none"], keyring)).toEqual({ ok: true });
    expect(await facts(user.id)).toMatchObject({ noPortfolio: true, portfolioUrl: null });
    await saveSetupAnswer(db, user.id, "portfolioUrl", ["https://ada.dev"], keyring);
    expect(await facts(user.id)).toMatchObject({ noPortfolio: null, portfolioUrl: "https://ada.dev" });
    await saveSetupAnswer(db, user.id, "portfolioUrl", ["none"], keyring);
    await saveSetupAnswer(db, user.id, "portfolioUrl", [], keyring);
    expect(await facts(user.id)).toMatchObject({ noPortfolio: null, portfolioUrl: null });
  });

  it("saves the GitHub link the server holds, and nothing when there is none", async () => {
    const { user } = await seedApplication(db);
    expect((await saveSetupAnswer(db, user.id, "portfolioUrl", ["github"], keyring)).ok).toBe(false);
    await saveSetupAnswer(db, user.id, "githubUrl", ["https://github.com/ada"], keyring);
    expect(await saveSetupAnswer(db, user.id, "portfolioUrl", ["github"], keyring)).toEqual({ ok: true });
    expect((await facts(user.id)).portfolioUrl).toBe("https://github.com/ada");
  });
});
