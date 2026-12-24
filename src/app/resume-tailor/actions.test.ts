import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applications, tailoredResumes } from "@/db/schema";
import { getLatestTailored, getTailoringState, insertDraft } from "@/db/tailored-resumes";
import { LocalDiskStorage, newResumeKey } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import { applyToBulletAction, confirmClaimsAction, undoApplyAction, addKeywordAction, reviewTailoredAction, runWithTailoredAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, storage: undefined as unknown, send: vi.fn(), enqueue: vi.fn() }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/storage-server", () => ({ getStorage: () => state.storage }));
vi.mock("@/lib/queue-server", () => ({ getRedis: () => ({}), getResumeTailorQueue: () => ({}), getRunQueue: () => ({}) }));
vi.mock("@/queue/enqueue", () => ({ sendRunSignal: state.send, enqueueResumeTailor: vi.fn(), enqueueApplicationRun: state.enqueue }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
beforeAll(async () => {
  t = await createTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "approve-"));
  state.db = t.db;
  state.storage = new LocalDiskStorage(dir);
});
afterAll(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => {
  state.send.mockReset();
  state.enqueue.mockReset();
});

async function seed(awaiting: boolean) {
  const s = await seedApplication(t.db);
  const userId = s.user.id;
  if (awaiting) await t.db.update(applications).set({ status: "AWAITING_HUMAN", humanActionReason: "FINAL_REVIEW", startedAt: new Date() }).where(eq(applications.id, s.app.id));
  await insertDraft(t.db, {
    userId,
    applicationId: s.app.id,
    content: { experience: [], projects: [], skills: [], education: [] },
    lint: { issues: [], keywords: { used: [], unused: [], missing: [] }, wordCount: 0 },
    fileKey: newResumeKey(userId, "pdf"),
  });
  const row = await getLatestTailored(t.db, userId, s.app.id);
  if (!row) throw new Error("no draft");
  return { userId, applicationId: s.app.id, rowId: row.id };
}

const submit = (s: { applicationId: string; rowId: string }, intent = "approve") => {
  const fd = new FormData();
  fd.set("intent", intent);
  return reviewTailoredAction(s.applicationId, s.rowId, {}, fd);
};

describe("approving a tailored resume", () => {
  it("signals the run that is waiting for the owner", async () => {
    const s = await seed(true);
    state.userId = s.userId;
    expect((await submit(s)).ok).toBe(true);
    expect(state.send).toHaveBeenCalledExactlyOnceWith({}, s.applicationId, expect.objectContaining({ kind: "SWAP_RESUME", tailoredResumeId: s.rowId, attempt: 0, userId: s.userId }));
    expect((await getTailoringState(t.db, s.userId, s.applicationId))?.resumeUsed).toBe("SWAPPING");
  });

  it("sends nothing when no run is waiting, on save, or for someone else", async () => {
    const queued = await seed(false);
    state.userId = queued.userId;
    expect((await submit(queued)).ok).toBe(true);
    const waiting = await seed(true);
    state.userId = waiting.userId;
    await submit(waiting, "save");
    state.userId = queued.userId;
    expect((await submit(waiting)).ok).toBeUndefined();
    expect(state.send).not.toHaveBeenCalled();
  });
});

describe("reopening or retrying with the tailored resume", () => {
  const fail = async (failureCode: string) => {
    const s = await seed(false);
    await t.db.update(applications).set({ status: "FAILED", failureCode, failureReason: "test", failedAt: new Date() }).where(eq(applications.id, s.applicationId));
    state.userId = s.userId;
    return s;
  };
  const go = (s: { applicationId: string; rowId: string }, fields: Record<string, string> = {}) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    return runWithTailoredAction(s.applicationId, s.rowId, {}, fd);
  };
  const statusOf = async (id: string) => (await t.db.select().from(applications).where(eq(applications.id, id)))[0].status;
  const resumeStatus = async (s: { userId: string; applicationId: string }) => (await getLatestTailored(t.db, s.userId, s.applicationId))?.status;

  it.each(["PREPARED", "NETWORK_ERROR"])("approves and queues a %s application", async (code) => {
    const s = await fail(code);
    await expect(go(s, { previewed: "yes" })).rejects.toThrow(`redirect:/applications/${s.applicationId}/live`);
    expect(await statusOf(s.applicationId)).toBe("QUEUED");
    expect(await resumeStatus(s)).toBe("APPROVED");
    expect(state.enqueue).toHaveBeenCalledOnce();
  });

  it("needs a preview before approving a draft", async () => {
    const s = await fail("PREPARED");
    expect((await go(s)).error).toContain("Preview");
    expect(await statusOf(s.applicationId)).toBe("FAILED");
    expect(await resumeStatus(s)).toBe("DRAFT");
  });

  it("does not bypass the \"I checked\" rule", async () => {
    const s = await fail("SUBMIT_UNKNOWN");
    expect((await go(s, { previewed: "yes" })).error).toContain("tick the box");
    expect(await statusOf(s.applicationId)).toBe("FAILED");
    expect(state.enqueue).not.toHaveBeenCalled();
  });

  it("does nothing for someone else or for a run that is not failed", async () => {
    const theirs = await fail("PREPARED");
    state.userId = (await seed(false)).userId;
    expect((await go(theirs, { previewed: "yes" })).error).toBeDefined();
    const waiting = await seed(true);
    state.userId = waiting.userId;
    expect((await go(waiting, { previewed: "yes" })).error).toBeDefined();
    expect(await statusOf(theirs.applicationId)).toBe("FAILED");
    expect(await resumeStatus(theirs)).toBe("DRAFT");
    expect(state.enqueue).not.toHaveBeenCalled();
  });
});

describe("approving with flagged claims", () => {
  async function flagged(text: string) {
    const s = await seed(false);
    state.userId = s.userId;
    const row = await getLatestTailored(t.db, s.userId, s.applicationId);
    const bullet = { text, modelText: text, original: "Built it", source: 0 };
    await t.db
      .update(tailoredResumes)
      .set({ content: { ...row!.content, projects: [{ id: "p0", name: "App", bullets: [bullet] }] } })
      .where(eq(tailoredResumes.id, s.rowId));
    // Saving once records the findings the page would show.
    await submit(s, "save");
    const saved = (await getLatestTailored(t.db, s.userId, s.applicationId))!;
    const refs = saved.lint.issues.filter((i) => i.severity === "error").map((i) => ({ at: i.at!, code: i.code as "unsupported_number", message: i.message }));
    return { ...s, version: saved.updatedAt.getTime(), refs };
  }
  const anyway = (s: Awaited<ReturnType<typeof flagged>>, extra: Record<string, string> = { acknowledged: "yes" }) => {
    const fd = new FormData();
    fd.set("intent", "approve");
    fd.set("version", String(s.version));
    for (const [k, v] of Object.entries(extra)) fd.set(k, v);
    for (const ref of s.refs) fd.append("confirm", JSON.stringify(ref));
    return reviewTailoredAction(s.applicationId, s.rowId, {}, fd);
  };
  const latest = async (s: { userId: string; applicationId: string }) => (await getLatestTailored(t.db, s.userId, s.applicationId))!;

  it("refuses errors that are not confirmed, or confirmed without the acknowledgement", async () => {
    const s = await flagged("Built it for 900 users");
    expect(s.refs).not.toHaveLength(0);
    expect((await submit(s)).error).toContain("Fix or confirm");
    expect((await anyway({ ...s, version: (await latest(s)).updatedAt.getTime() }, {})).error).toBe("Invalid request.");
    expect((await latest(s)).status).toBe("DRAFT");
  });

  it("approves once every error is confirmed for the version on screen", async () => {
    const s = await flagged("Built it for 900 users");
    expect((await anyway({ ...s, version: s.version - 1 })).error).toBeDefined();
    expect((await latest(s)).content.confirmations).toBeUndefined();
    expect((await anyway(s)).ok).toBe(true);
    const row = await latest(s);
    expect(row.status).toBe("APPROVED");
    expect(row.content.confirmations).toHaveLength(s.refs.length);
  });

  it("keeps blocking a placeholder", async () => {
    const s = await flagged("Built it for [X] users");
    expect(s.refs.map((r) => r.message)).toContain("Contains a placeholder");
    expect((await anyway({ ...s, refs: s.refs.map((r) => ({ ...r, code: "unsupported_number" as const })) })).error).toContain("Fix or confirm");
    expect((await latest(s)).status).toBe("DRAFT");
  });

  it("records one kept claim without approving, and only for the owner", async () => {
    const s = await flagged("Built it for 900 users");
    state.userId = (await seed(false)).userId;
    expect((await confirmClaimsAction(s.applicationId, s.rowId, s.version, s.refs, true)).draft).toBeUndefined();
    state.userId = s.userId;
    expect((await confirmClaimsAction(s.applicationId, s.rowId, s.version, s.refs, false)).error).toBe("Invalid request.");
    const result = await confirmClaimsAction(s.applicationId, s.rowId, s.version, s.refs, true);
    expect(result.draft).toMatchObject({ status: "DRAFT", verification: { ownClaims: s.refs.length, allVerified: false } });
  });
});

describe("apply it", () => {
  async function drafted() {
    const s = await seed(false);
    state.userId = s.userId;
    const row = (await getLatestTailored(t.db, s.userId, s.applicationId))!;
    const bullet = { text: "Built the app", modelText: "Built the app", original: "Built the app", source: 0 };
    await t.db
      .update(tailoredResumes)
      .set({ content: { ...row.content, projects: [{ id: "p0", name: "App", bullets: [bullet] }] }, lint: { ...row.lint, keywords: { used: [], unused: ["Kubernetes"], missing: [] } } })
      .where(eq(tailoredResumes.id, s.rowId));
    return { ...s, version: (await getLatestTailored(t.db, s.userId, s.applicationId))!.updatedAt.getTime() };
  }

  it("adds the user's own words to a bullet, saves, and undoes", async () => {
    const s = await drafted();
    const applied = await applyToBulletAction(s.applicationId, s.rowId, s.version, { kind: "append", at: "p0:0", text: "used by 40 students" });
    expect(applied.draft).toMatchObject({ status: "DRAFT", canUndo: true });
    expect(applied.draft!.content.projects[0]!.bullets[0]!.text).toBe("Built the app, used by 40 students");
    const undone = await undoApplyAction(s.applicationId, s.rowId, applied.draft!.version);
    expect(undone.draft).toMatchObject({ canUndo: false });
    expect(undone.draft!.content.projects[0]!.bullets[0]!.text).toBe("Built the app");
  });

  it("refuses a skill the data does not back, and saves nothing", async () => {
    const s = await drafted();
    expect((await addKeywordAction(s.applicationId, s.rowId, "Kubernetes", s.version)).error).toContain("Not applied");
    expect((await getLatestTailored(t.db, s.userId, s.applicationId))!.updatedAt.getTime()).toBe(s.version);
  });

  it("is only for the owner", async () => {
    const s = await drafted();
    state.userId = (await seed(false)).userId;
    expect((await applyToBulletAction(s.applicationId, s.rowId, s.version, { kind: "original", at: "p0:0" })).draft).toBeUndefined();
    expect((await undoApplyAction(s.applicationId, s.rowId, s.version)).draft).toBeUndefined();
  });
});
