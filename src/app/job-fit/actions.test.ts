import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { runJobFit } from "@/lib/job-fit-load";
import { createTestDb, seedApplication } from "@/test/pglite";
import { simulateJobFitAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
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
