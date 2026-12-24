import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applications } from "@/db/schema";
import { getLatestTailored, getTailoringState, insertDraft } from "@/db/tailored-resumes";
import { LocalDiskStorage, newResumeKey } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import { reviewTailoredAction, runWithTailoredAction } from "./actions";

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
