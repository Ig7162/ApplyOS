import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applicationTailoring, candidateProfiles } from "@/db/schema";
import { eq } from "drizzle-orm";
import { createTestDb, seedApplication } from "@/test/pglite";
import { addBaseResume, listBaseResumes, removeBaseResume, resumeForJob, setResumeChoice } from "./base-resumes";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

const key = (userId: string, n: number) => `resumes/${userId}/00000000-0000-4000-8000-00000000000${n}.pdf`;

describe("other resumes", () => {
  it("keeps up to four, owner-scoped, and picks one for a job", async () => {
    const me = await seedApplication(t.db);
    const other = await seedApplication(t.db);
    const text = async () => "Java and SQL";
    await t.db.update(candidateProfiles).set({ baseResumeKey: key(me.user.id, 0) }).where(eq(candidateProfiles.userId, me.user.id));
    await t.db.insert(applicationTailoring).values({ applicationId: me.app.id, userId: me.user.id, postingText: "We use Python and SQL." });
    expect(await resumeForJob(t.db, me.user.id, me.app.id, text)).toBeNull();

    expect(await addBaseResume(t.db, me.user.id, { label: "Data", key: key(other.user.id, 1), tech: [] })).toMatchObject({ ok: false });
    const added = await addBaseResume(t.db, me.user.id, { label: "Data", key: key(me.user.id, 1), tech: ["Python", "SQL"] });
    expect(added.ok).toBe(true);
    for (let i = 2; i <= 4; i++) expect(await addBaseResume(t.db, me.user.id, { label: `r${i}`, key: key(me.user.id, i), tech: [] })).toMatchObject({ ok: true });
    expect(await addBaseResume(t.db, me.user.id, { label: "fifth", key: key(me.user.id, 5), tech: [] })).toMatchObject({ ok: false });
    expect(await listBaseResumes(t.db, other.user.id)).toEqual([]);

    const dataId = (await listBaseResumes(t.db, me.user.id))[0]!.id;
    expect((await resumeForJob(t.db, me.user.id, me.app.id, text))?.pick).toMatchObject({ id: dataId, chosen: false });
    expect(await resumeForJob(t.db, other.user.id, me.app.id, text)).toBeNull();

    expect(await setResumeChoice(t.db, other.user.id, me.app.id, "main")).toBe(false);
    expect(await setResumeChoice(t.db, me.user.id, me.app.id, other.app.id)).toBe(false);
    expect(await setResumeChoice(t.db, me.user.id, me.app.id, "main")).toBe(true);
    expect((await resumeForJob(t.db, me.user.id, me.app.id, text))?.pick).toMatchObject({ id: "main", chosen: true });

    expect(await removeBaseResume(t.db, other.user.id, dataId)).toBeNull();
    expect(await removeBaseResume(t.db, me.user.id, dataId)).toBe(key(me.user.id, 1));
  });
});
