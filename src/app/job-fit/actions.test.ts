import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { getLatestTailored, insertDraft } from "@/db/tailored-resumes";
import { newResumeKey } from "@/lib/storage";
import { runJobFit } from "@/lib/job-fit-load";
import { createTestDb, seedApplication } from "@/test/pglite";
import { applyFitFixAction, simulateJobFitAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/lib/storage-server", () => ({ getStorage: () => ({ put: async () => undefined, delete: async () => undefined }) }));
vi.mock("@/lib/session", () => ({
  verifySession: async () => {
    if (!state.userId) throw new Error("redirect:/login");
    return { userId: state.userId };
  },
}));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(async () => {
  await t.close();
});

async function seed() {
  const s = await seedApplication(t.db);
  await t.db.insert(schema.applicationTailoring).values({ applicationId: s.app.id, userId: s.user.id, postingText: "Kubernetes required." });
  return s;
}

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};

describe("simulateJobFitAction", () => {
  it("needs a session", async () => {
    state.userId = "";
    await expect(simulateJobFitAction({}, form({ posting: "Python" }))).rejects.toThrow("redirect:/login");
  });

  it("uses the application's captured posting, and prefers pasted text", async () => {
    const a = await seed();
    state.userId = a.user.id;
    const captured = await simulateJobFitAction({}, form({ applicationId: a.app.id }));
    expect(captured.variants?.map((v) => v.id)).toEqual(["profile"]);
    expect(captured.variants?.[0]?.sim.gaps).toEqual([{ name: "Kubernetes", preferred: false }]);
    const pasted = await simulateJobFitAction({}, form({ applicationId: a.app.id, posting: "Python required." }));
    expect(pasted.variants?.[0]?.sim.gaps.map((g) => g.name)).toEqual(["Python"]);
  });

  it("never reads another user's application, even with pasted text", async () => {
    const a = await seed();
    const b = await seedApplication(t.db);
    state.userId = b.user.id;
    for (const posting of ["", "Python"]) {
      expect(await simulateJobFitAction({}, form({ applicationId: a.app.id, posting }))).toEqual({ error: "That application was not found." });
    }
    expect(await runJobFit(t.db, b.user.id, { applicationId: a.app.id }, new Date())).toEqual({ ok: false, reason: "not_found" });
  });

  it("says when there is no posting or no profile", async () => {
    const b = await seedApplication(t.db);
    state.userId = b.user.id;
    expect((await simulateJobFitAction({}, form({ applicationId: b.app.id }))).error).toContain("paste a job posting");
    await t.db.update(schema.candidateProfiles).set({ isDefault: false }).where(eq(schema.candidateProfiles.userId, b.user.id));
    expect((await simulateJobFitAction({}, form({ posting: "Python" }))).error).toContain("profile");
  });

  it("puts an approved tailored version first", async () => {
    const a = await seed();
    await t.db.insert(schema.tailoredResumes).values({
      userId: a.user.id,
      applicationId: a.app.id,
      status: "APPROVED",
      content: { experience: [], projects: [], skills: [{ name: "Skills", keywords: ["Kubernetes"] }], education: [] },
      lint: { issues: [], wordCount: 1, keywords: { used: [], unused: [], missing: [] } },
      fileKey: `resumes/${a.user.id}/x.pdf`,
    });
    const outcome = await runJobFit(t.db, a.user.id, { applicationId: a.app.id }, new Date());
    expect(outcome.ok && outcome.variants.map((v) => v.id)).toEqual(["tailored", "profile"]);
  });
});

describe("applyFitFixAction", () => {
  it("applies the fix to the tailored draft, and only for its owner", async () => {
    const a = await seed();
    state.userId = a.user.id;
    const simple = "Built the intake form";
    const counted = "Cut triage time 52% for the support team";
    const profile = (await t.db.select().from(schema.candidateProfiles).where(eq(schema.candidateProfiles.userId, a.user.id)))[0]!;
    await t.db
      .update(schema.candidateProfiles)
      .set({ isDefault: true, resumeData: { ...profile.resumeData, work: [{ company: "Acme", title: "Software Engineer", startDate: "2025-01", endDate: null, highlights: [simple, counted] }] } })
      .where(eq(schema.candidateProfiles.id, profile.id));
    const bullet = (text: string, source: number) => ({ text, modelText: text, original: text, source });
    await insertDraft(t.db, {
      userId: a.user.id,
      applicationId: a.app.id,
      content: { experience: [{ id: "w0", company: "Acme", title: "Software Engineer", dates: "2025", bullets: [bullet(simple, 0), bullet(counted, 1)] }], projects: [], skills: [], education: [] },
      lint: { issues: [], keywords: { used: [], unused: [], missing: [] }, wordCount: 0 },
      fileKey: newResumeKey(a.user.id, "pdf"),
    });
    const request = { applicationId: a.app.id, title: "", posting: "" };
    const sim = await simulateJobFitAction({}, form(request));
    expect(sim.draft?.fix).toMatchObject({ kind: "lead_with_number", bullet: counted });

    state.userId = (await seedApplication(t.db)).user.id;
    expect((await applyFitFixAction(request, sim.draft!.rowId, sim.draft!.version)).version).toBeUndefined();
    state.userId = a.user.id;
    expect((await applyFitFixAction(request, sim.draft!.rowId, sim.draft!.version)).error).toBeUndefined();
    const row = await getLatestTailored(t.db, a.user.id, a.app.id);
    expect(row!.content.experience[0]!.bullets.map((b) => b.text)).toEqual([counted, simple]);
  });
});
