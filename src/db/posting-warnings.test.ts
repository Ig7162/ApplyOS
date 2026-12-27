import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listClearanceWarnings, recordClearanceAsk } from "@/db/posting-warnings";
import { candidateProfiles } from "@/db/schema";
import { getSetupRecord, saveEmployerDetails, saveSetupAnswer } from "@/db/setup-answers";
import { employerKey } from "@/domain/employer-details";
import { loadEeoKeyring } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication } from "@/test/pglite";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

const keyring = loadEeoKeyring({ EEO_ENCRYPTION_KEY: "a".repeat(64) });
const resume = {
  schemaVersion: 1 as const,
  basics: { fullName: "Sam Doe", email: "sam@example.com", location: { country: "US" }, links: [] },
  work: [{ company: "Acme", title: "Intern", startDate: "2026-06", endDate: null, highlights: [] }],
  education: [],
  skills: [],
  certifications: [],
  projects: [],
};

describe("past employers and posting warnings", () => {
  it("saves details only for a job on the profile", async () => {
    const s = await seedApplication(t.db);
    await t.db.update(candidateProfiles).set({ resumeData: resume, isDefault: true }).where(eq(candidateProfiles.id, s.profile.id));
    const key = employerKey(resume.work[0]!);
    expect((await saveEmployerDetails(t.db, s.user.id, "gone|2020-01", { city: "X" })).ok).toBe(false);
    expect((await saveEmployerDetails(t.db, s.user.id, key, { city: "Raleigh", country: "United States" })).ok).toBe(true);
    expect((await getSetupRecord(t.db, s.user.id, keyring)).facts.employers).toEqual([{ key, city: "Raleigh", country: "United States" }]);
    await saveEmployerDetails(t.db, s.user.id, key, { city: "", country: "United States" });
    expect((await getSetupRecord(t.db, s.user.id, keyring)).facts.employers).toEqual([]);
  });

  it("warns the owner only when they saved that they hold no clearance", async () => {
    const s = await seedApplication(t.db);
    const other = await seedApplication(t.db);
    await t.db.update(candidateProfiles).set({ isDefault: true }).where(eq(candidateProfiles.id, s.profile.id));
    await recordClearanceAsk(t.db, other.user.id, s.app.id);
    await recordClearanceAsk(t.db, s.user.id, s.app.id);
    await recordClearanceAsk(t.db, s.user.id, s.app.id);
    expect(await listClearanceWarnings(t.db, s.user.id, [s.app.id], keyring)).toEqual(new Set());
    expect((await saveSetupAnswer(t.db, s.user.id, "clearanceLevel", ["none"], keyring)).ok).toBe(true);
    expect(await listClearanceWarnings(t.db, s.user.id, [s.app.id], keyring)).toEqual(new Set([s.app.id]));
    expect(await listClearanceWarnings(t.db, other.user.id, [s.app.id], keyring)).toEqual(new Set());
  });
});
