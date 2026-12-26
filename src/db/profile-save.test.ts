import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadSaveOffers, saveForNextTime } from "@/db/profile-save";
import { saveRunReport } from "@/db/run-reports";
import { candidateProfiles } from "@/db/schema";
import { getSetupRecord } from "@/db/setup-answers";
import { commonAnswersSchema, resumeDataSchema } from "@/db/types";
import { reportEntry } from "@/domain/fill-report";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";

const keyring = { current: parseEeoKey("a".repeat(64)), previous: [] };
let db: TestDb;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ db, close } = await createTestDb());
});
afterAll(() => close());

const profile = async (userId: string) => (await db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, userId)))[0]!;
const open = (label: string, kind = "text", options?: string[]) => reportEntry({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", options });

async function setup() {
  const seeded = await seedApplication(db);
  const resume = resumeDataSchema.parse((await profile(seeded.user.id)).resumeData);
  await db.update(candidateProfiles).set({ resumeData: { ...resume, education: [{ institution: "State University", endDate: "2024-05" }] } }).where(eq(candidateProfiles.userId, seeded.user.id));
  const entries = [open("GPA"), open("How did you hear about us?")];
  await saveRunReport(db, { userId: seeded.user.id, applicationId: seeded.app.id, attempt: seeded.app.attemptCount, entries }, keyring);
  return { userId: seeded.user.id, id: seeded.app.id, entries };
}

describe("saving for next time", () => {
  it("fills an empty GPA, then asks before replacing it", async () => {
    const { userId, id, entries } = await setup();
    expect((await loadSaveOffers(db, userId, entries, keyring)).GPA).toEqual({ gap: true });
    const save = (value: string, replace = false) => saveForNextTime(db, userId, keyring, { applicationId: id, label: "GPA", values: [value], replace });
    expect(await save("3.6")).toEqual({ status: "saved" });
    expect((await profile(userId)).resumeData).toMatchObject({ education: [{ gpa: "3.6" }] });
    expect((await getSetupRecord(db, userId, keyring)).profileVersion).toBe(1);
    expect(await save("3.9")).toMatchObject({ status: "replace", current: "3.6" });
    expect((await profile(userId)).resumeData).toMatchObject({ education: [{ gpa: "3.6" }] });
    expect(await save("3.9", true)).toEqual({ status: "saved" });
    expect((await loadSaveOffers(db, userId, entries, keyring)).GPA).toEqual({ gap: false });
  });

  it("names the degree the saved level stood for, with no replace question", async () => {
    const { userId, id } = await setup();
    const { resumeData } = await profile(userId);
    const resume = resumeDataSchema.parse(resumeData);
    await db.update(candidateProfiles).set({ resumeData: { ...resume, education: [{ institution: "State University", degree: "Bachelor's Degree" }] } }).where(eq(candidateProfiles.userId, userId));
    const entries = [open("Degree", "combobox", ["Bachelor of Arts", "Bachelor of Science"])];
    await saveRunReport(db, { userId, applicationId: id, attempt: 0, entries }, keyring);
    expect((await loadSaveOffers(db, userId, entries, keyring)).Degree).toEqual({ gap: false });
    expect(await saveForNextTime(db, userId, keyring, { applicationId: id, label: "Degree", values: ["Bachelor of Science"], replace: false })).toEqual({ status: "saved" });
    expect((await profile(userId)).resumeData).toMatchObject({ education: [{ degree: "Bachelor of Science" }] });
    // A different degree of its own name is a change: asked first.
    expect(await saveForNextTime(db, userId, keyring, { applicationId: id, label: "Degree", values: ["Bachelor of Arts"], replace: false })).toMatchObject({ status: "replace" });
  });

  it("writes a common answer through the setup writer, only for the owner", async () => {
    const { userId, id } = await setup();
    const other = await seedApplication(db);
    const input = { applicationId: id, label: "How did you hear about us?", values: ["LinkedIn"], replace: false };
    expect((await saveForNextTime(db, other.user.id, keyring, input)).status).toBe("unsaved");
    expect(await saveForNextTime(db, userId, keyring, input)).toEqual({ status: "saved" });
    expect(commonAnswersSchema.parse((await profile(userId)).commonAnswers).referralSource).toBe("LinkedIn");
  });
});
