import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { candidateProfiles, users } from "@/db/schema";
import { eeoDefaultsSchema } from "@/db/types";
import { parseProfileForm } from "@/domain/profile-form";
import { isEeoEnvelope, parseEeoKey, type EeoKeyring } from "@/lib/eeo-crypto";
import { createTestDb, type TestDb } from "@/test/pglite";
import { reencryptAllEeo } from "./eeo-reencrypt";
import { EeoKeyMissingError, EeoMalformedError, prepareStoredEeo, readStoredEeo, tryReadStoredEeo } from "./eeo-storage";
import { getDefaultProfile, saveDefaultProfile } from "./profiles";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const ringA: EeoKeyring = { current: parseEeoKey("a".repeat(64)), previous: [] };
const ringB: EeoKeyring = { current: parseEeoKey("b".repeat(64)), previous: [parseEeoKey("a".repeat(64))] };

async function newUser(): Promise<string> {
  const [u] = await db.insert(users).values({ email: `${crypto.randomUUID()}@example.com`, name: "T" }).returning({ id: users.id });
  return u.id;
}

function parsed(extra: Record<string, string> = {}) {
  const fd = new FormData();
  for (const [k, v] of Object.entries({ fullName: "Ada", email: "ada@example.com", country: "US", ...extra })) fd.append(k, v);
  const r = parseProfileForm(fd);
  if (!r.ok) throw new Error(JSON.stringify(r.fieldErrors));
  return r.value;
}

const rawEeo = async (userId: string) => (await db.select({ id: candidateProfiles.id, eeo: candidateProfiles.eeoDefaults }).from(candidateProfiles).where(eq(candidateProfiles.userId, userId)))[0];

describe("EEO answers at rest", () => {
  it("stores consented answers as ciphertext and reads them back", async () => {
    const uid = await newUser();
    await saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Female" }), new Date("2026-12-20T00:00:00Z"), { keyring: ringA });

    const stored = await rawEeo(uid);
    expect(isEeoEnvelope(stored?.eeo)).toBe(true);
    expect(JSON.stringify(stored?.eeo)).not.toContain("Female");

    const profile = await getDefaultProfile(db, uid, { keyring: ringA });
    expect(profile?.eeoDefaults).toMatchObject({ gender: "Female", consentedAt: "2026-12-20T00:00:00.000Z" });
  });

  it("keeps the original consent time across later saves", async () => {
    const uid = await newUser();
    await saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Female" }), new Date("2026-12-20T00:00:00Z"), { keyring: ringA });
    await saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Male" }), new Date("2027-01-01T00:00:00Z"), { keyring: ringA });
    expect((await getDefaultProfile(db, uid, { keyring: ringA }))?.eeoDefaults).toMatchObject({
      gender: "Male",
      consentedAt: "2026-12-20T00:00:00.000Z",
    });
  });

  it("stores nothing sensitive, and needs no key, when there is no consent or consent is withdrawn", async () => {
    const uid = await newUser();
    await saveDefaultProfile(db, uid, parsed(), new Date(), { keyring: null });
    expect(isEeoEnvelope((await rawEeo(uid))?.eeo)).toBe(false);

    await saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Female" }), new Date(), { keyring: ringA });
    await saveDefaultProfile(db, uid, parsed(), new Date(), { keyring: null }); // withdraw, key unavailable
    expect(await getDefaultProfile(db, uid, { keyring: null })).toMatchObject({ eeoDefaults: { gender: "DECLINE", consentedAt: null } });
    expect(isEeoEnvelope((await rawEeo(uid))?.eeo)).toBe(false);
  });

  it("refuses to save real answers without a key instead of falling back to plaintext", async () => {
    const uid = await newUser();
    await expect(saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Female" }), new Date(), { keyring: null })).rejects.toBeInstanceOf(
      EeoKeyMissingError,
    );
    expect(await rawEeo(uid)).toBeUndefined();
  });

  it("will not read ciphertext without a key, and will not read it under a different profile", async () => {
    const a = await newUser();
    const b = await newUser();
    await saveDefaultProfile(db, a, parsed({ eeoConsent: "on", eeoGender: "Female" }), new Date(), { keyring: ringA });
    await saveDefaultProfile(db, b, parsed(), new Date(), { keyring: ringA });
    await expect(getDefaultProfile(db, a, { keyring: null })).rejects.toBeInstanceOf(EeoKeyMissingError);

    // Copying A's ciphertext into B's row must not decrypt: B sees declined answers and a warning, never A's data.
    const stolen = (await rawEeo(a))?.eeo;
    await db.update(candidateProfiles).set({ eeoDefaults: stolen as never }).where(eq(candidateProfiles.userId, b));
    const seenByB = await getDefaultProfile(db, b, { keyring: ringA });
    expect(seenByB?.eeoUnreadable).toBe(true);
    expect(seenByB?.eeoDefaults).toMatchObject({ gender: "DECLINE", consentedAt: null });
  });

  it("does not lock the profile page when the key was lost or changed, and recovers on the next save", async () => {
    const uid = await newUser();
    await saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Female" }), new Date("2026-12-20T00:00:00Z"), { keyring: ringA });
    const otherKey: EeoKeyring = { current: parseEeoKey("c".repeat(64)), previous: [] };

    const locked = await getDefaultProfile(db, uid, { keyring: otherKey });
    expect(locked?.eeoUnreadable).toBe(true);
    expect(locked?.eeoDefaults).toMatchObject({ gender: "DECLINE", consentedAt: null });
    expect(locked?.resumeData.basics.fullName).toBe("Ada"); // the rest of the profile still loads

    await saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Male" }), new Date("2027-01-01T00:00:00Z"), { keyring: otherKey });
    const healed = await getDefaultProfile(db, uid, { keyring: otherKey });
    expect(healed?.eeoUnreadable).toBe(false);
    expect(healed?.eeoDefaults).toMatchObject({ gender: "Male", consentedAt: "2027-01-01T00:00:00.000Z" });
    // This row now lives under a key the re-encrypt tests below do not hold; remove it so those tests stay independent.
    await db.delete(candidateProfiles).where(eq(candidateProfiles.userId, uid));
  });

  it("never turns a malformed envelope into all-DECLINE", () => {
    expect(() => readStoredEeo({ v: 2, kid: "x", iv: "x", ct: "x", tag: "x" }, "id", ringA)).toThrow(EeoMalformedError);
    expect(() => readStoredEeo({ ct: "x" }, "id", ringA)).toThrow(EeoMalformedError);
    expect(tryReadStoredEeo({ gender: 42 }, "id", ringA)).toEqual({ ok: false, reason: "MALFORMED" });
  });

  it("says why a stored value is unreadable", () => {
    const envelope = prepareStoredEeo(eeoDefaultsSchema.parse({ gender: "Female", consentedAt: "2026-12-20T00:00:00.000Z" }), "profile-1", ringA);
    expect(tryReadStoredEeo(envelope, "profile-1", ringA)).toMatchObject({ ok: true });
    expect(tryReadStoredEeo(envelope, "profile-1", { current: parseEeoKey("c".repeat(64)), previous: [] })).toEqual({ ok: false, reason: "KEY_NOT_FOUND" });
    expect(tryReadStoredEeo(envelope, "profile-2", ringA)).toEqual({ ok: false, reason: "DECRYPTION_FAILED" });
    expect(() => tryReadStoredEeo(envelope, "profile-1", null)).toThrow(EeoKeyMissingError);
  });

  it("still reads legacy plaintext rows", () => {
    const legacy = eeoDefaultsSchema.parse({ gender: "Female", consentedAt: "2026-12-20T00:00:00.000Z" });
    expect(readStoredEeo(legacy, "id", null)).toEqual(legacy);
    expect(isEeoEnvelope(prepareStoredEeo(legacy, "id", ringA))).toBe(true);
  });
});

describe("reencryptAllEeo", () => {
  async function legacyRow(gender: string) {
    const uid = await newUser();
    await saveDefaultProfile(db, uid, parsed(), new Date(), { keyring: null });
    const plain = eeoDefaultsSchema.parse({ gender, consentedAt: "2026-12-20T00:00:00.000Z" });
    await db.update(candidateProfiles).set({ eeoDefaults: plain }).where(eq(candidateProfiles.userId, uid));
    return uid;
  }

  it("encrypts legacy plaintext, then leaves it alone", async () => {
    const uid = await legacyRow("Female");
    const dry = await reencryptAllEeo(db, ringA, { dryRun: true });
    expect(dry.encrypted).toBeGreaterThanOrEqual(1);
    expect(isEeoEnvelope((await rawEeo(uid))?.eeo)).toBe(false);

    const first = await reencryptAllEeo(db, ringA);
    expect(first.failed).toBe(0);
    expect(isEeoEnvelope((await rawEeo(uid))?.eeo)).toBe(true);
    expect((await getDefaultProfile(db, uid, { keyring: ringA }))?.eeoDefaults.gender).toBe("Female");

    const again = await reencryptAllEeo(db, ringA);
    expect(again.encrypted).toBe(0);
    expect(again.rotated).toBe(0);
  });

  it("moves rows to a new key and keeps the old key readable until then", async () => {
    const uid = await legacyRow("Male");
    await reencryptAllEeo(db, ringA);
    const before = (await rawEeo(uid))?.eeo;

    const report = await reencryptAllEeo(db, ringB);
    expect(report.rotated).toBeGreaterThanOrEqual(1);
    const after = (await rawEeo(uid))?.eeo;
    expect(JSON.stringify(after)).not.toBe(JSON.stringify(before));
    expect((await getDefaultProfile(db, uid, { keyring: { current: ringB.current, previous: [] } }))?.eeoDefaults.gender).toBe("Male");
  });

  it("counts a row it cannot decrypt as failed and leaves it untouched", async () => {
    const uid = await legacyRow("Male");
    await reencryptAllEeo(db, ringA);
    const before = JSON.stringify((await rawEeo(uid))?.eeo);
    const stranger: EeoKeyring = { current: parseEeoKey("c".repeat(64)), previous: [] };
    const report = await reencryptAllEeo(db, stranger);
    expect(report.failed).toBeGreaterThanOrEqual(1);
    expect(report.failures.KEY_NOT_FOUND).toBeGreaterThanOrEqual(1);
    expect(report.failures.OTHER).toBe(0);
    expect(JSON.stringify((await rawEeo(uid))?.eeo)).toBe(before);
  });
});
