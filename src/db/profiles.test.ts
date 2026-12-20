import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { candidateProfiles, users } from "@/db/schema";
import { parseProfileForm } from "@/domain/profile-form";
import { createTestDb, type TestDb } from "@/test/pglite";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { getDefaultProfile, saveDefaultProfile, setBaseResumeKey } from "./profiles";

const keyring = { current: parseEeoKey("d".repeat(64)), previous: [] };

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  vi.stubEnv("EEO_ENCRYPTION_KEY", "d".repeat(64)); // reads of consented (encrypted) answers use the environment key
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await ctx.close();
});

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

describe("profiles data layer", () => {
  it("returns null before a profile exists", async () => {
    expect(await getDefaultProfile(db, await newUser())).toBeNull();
  });

  it("creates then updates a single default profile", async () => {
    const uid = await newUser();
    const a = await saveDefaultProfile(db, uid, parsed());
    const b = await saveDefaultProfile(db, uid, parsed({ fullName: "Ada L" }));
    expect(b.id).toBe(a.id);
    const rows = await db.select({ id: candidateProfiles.id }).from(candidateProfiles).where(eq(candidateProfiles.userId, uid));
    expect(rows).toHaveLength(1);
    expect((await getDefaultProfile(db, uid))?.resumeData.basics.fullName).toBe("Ada L");
  });

  it("defaults EEO to all DECLINE with no consent", async () => {
    const uid = await newUser();
    await saveDefaultProfile(db, uid, parsed({ eeoGender: "Female" }));
    expect((await getDefaultProfile(db, uid))?.eeoDefaults).toMatchObject({ gender: "DECLINE", consentedAt: null });
  });

  it("stamps consent once, keeps it across saves, and clears it on withdrawal", async () => {
    const uid = await newUser();
    const t1 = new Date("2026-01-01T00:00:00Z");
    await saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Female" }), t1, { keyring });
    let p = await getDefaultProfile(db, uid);
    expect(p?.eeoDefaults).toMatchObject({ gender: "Female", consentedAt: t1.toISOString() });

    await saveDefaultProfile(db, uid, parsed({ eeoConsent: "on", eeoGender: "Male" }), new Date("2026-06-01T00:00:00Z"), { keyring });
    p = await getDefaultProfile(db, uid);
    expect(p?.eeoDefaults).toMatchObject({ gender: "Male", consentedAt: t1.toISOString() });

    await saveDefaultProfile(db, uid, parsed());
    p = await getDefaultProfile(db, uid);
    expect(p?.eeoDefaults).toMatchObject({ gender: "DECLINE", consentedAt: null });
  });

  it("isolates users from each other", async () => {
    const a = await newUser();
    const b = await newUser();
    await saveDefaultProfile(db, a, parsed({ fullName: "Alice" }));
    await saveDefaultProfile(db, b, parsed({ fullName: "Bob" }));
    expect((await getDefaultProfile(db, a))?.resumeData.basics.fullName).toBe("Alice");
    expect((await getDefaultProfile(db, b))?.resumeData.basics.fullName).toBe("Bob");
  });

  it("setBaseResumeKey needs a profile, returns the previous key, and is owner-scoped", async () => {
    const a = await newUser();
    const b = await newUser();
    expect(await setBaseResumeKey(db, a, "resumes/k1.pdf")).toBeNull();
    await saveDefaultProfile(db, a, parsed());
    await saveDefaultProfile(db, b, parsed());
    expect(await setBaseResumeKey(db, a, "resumes/k1.pdf")).toEqual({ previousKey: null });
    expect(await setBaseResumeKey(db, a, "resumes/k2.pdf")).toEqual({ previousKey: "resumes/k1.pdf" });
    expect((await getDefaultProfile(db, b))?.baseResumeKey).toBeNull();
    expect((await getDefaultProfile(db, a))?.baseResumeKey).toBe("resumes/k2.pdf");
  });
});
