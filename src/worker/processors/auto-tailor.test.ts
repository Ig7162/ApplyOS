import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applicationEvents, candidateProfiles } from "@/db/schema";
import {
  getApprovedFileKey,
  getLatestTailored,
  getTailoringState,
  isTailorAutoUse,
  listAutoTailored,
  rejectTailored,
  saveResumeFacts,
  saveTailorSettings,
  setTailoringEnabled,
} from "@/db/tailored-resumes";
import { sampleFacts, samplePosting, sampleReply, sampleResume } from "@/domain/resume-test-data";
import { LocalDiskStorage } from "@/lib/storage";
import { reviewTailored } from "@/lib/tailored-resume-service";
import { createTestDb, seedApplication } from "@/test/pglite";
import { createAiRuntime, type AiEnv } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch } from "../ai/test-fakes";
import { createRunTailoring } from "./resume-tailor";

let t: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
let storage: LocalDiskStorage;
beforeAll(async () => {
  t = await createTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "auto-tailor-"));
  storage = new LocalDiskStorage(dir);
});
afterAll(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});

const posting = `${samplePosting} `.repeat(8);
/** Every bullet has a strong verb, a technology and a number from its own source: no lint finding. */
const cleanReply = JSON.stringify({
  experience: [
    { id: "w0", bullets: [{ source: 0, text: "Reduced CI time from 20 to 8 min with Playwright and GitHub Actions" }] },
    { id: "w1", bullets: [{ source: 0, text: "Built a TypeScript menu site for 300 users" }] },
  ],
  projects: [],
  skills: [{ name: "Languages", keywords: ["TypeScript"] }],
});

async function seed(auto = true) {
  const s = await seedApplication(t.db);
  await t.db.update(candidateProfiles).set({ resumeData: { ...sampleResume, work: [sampleResume.work[0]!, { ...sampleResume.work[1]!, highlights: ["Built a TypeScript menu site for 300 users"] }] } }).where(eq(candidateProfiles.id, s.profile.id));
  await saveResumeFacts(t.db, s.user.id, sampleFacts);
  await saveTailorSettings(t.db, s.user.id, { tailorResume: true, autoUse: auto });
  return { userId: s.user.id, applicationId: s.app.id };
}

function tailoring(opts: { reply?: string; env?: Partial<AiEnv>; hang?: boolean; timeoutMs?: number } = {}) {
  const fetch = fakeFetch(() => (opts.hang ? new Promise<Response>(() => undefined) : completion(opts.reply ?? cleanReply)));
  const queue = { add: vi.fn(async () => ({})) };
  const ai = createAiRuntime(aiEnv(opts.env), { fetch: fetch.fetch, redis: fakeCounters(), clock: fakeClock() });
  const api = createRunTailoring({ db: t.db, storage, queue: queue as unknown as Queue, ai, ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}) });
  return { api, queue, sent: fetch };
}
const signal = () => new AbortController().signal;
const notes = async (applicationId: string) =>
  (await t.db.select({ m: applicationEvents.message }).from(applicationEvents).where(eq(applicationEvents.applicationId, applicationId))).map((e) => e.m);

describe("tailor and use automatically", () => {
  it("is off by default and cannot be on without tailoring", async () => {
    const s = await seedApplication(t.db);
    expect(await isTailorAutoUse(t.db, s.user.id)).toBe(false);
    await saveTailorSettings(t.db, s.user.id, { tailorResume: false, autoUse: true });
    expect(await isTailorAutoUse(t.db, s.user.id)).toBe(false);
    await saveTailorSettings(t.db, s.user.id, { tailorResume: true, autoUse: true });
    expect(await isTailorAutoUse(t.db, s.user.id)).toBe(true);
    await setTailoringEnabled(t.db, s.user.id, false);
    await setTailoringEnabled(t.db, s.user.id, true);
    expect(await isTailorAutoUse(t.db, s.user.id)).toBe(false);
  });

  it("uses a clean resume, marked auto-approved and visible only to its owner", async () => {
    const ids = await seed();
    const other = await seed();
    const { api } = tailoring();
    const result = await api.tailorNow(ids.userId, ids.applicationId, posting, signal());
    const row = await getLatestTailored(t.db, ids.userId, ids.applicationId);
    expect(row?.lint.issues).toEqual([]);
    expect(row).toMatchObject({ status: "APPROVED", autoApproved: true });
    expect(result.kind).toBe("TAILORED");
    const key = await getApprovedFileKey(t.db, ids.userId, ids.applicationId);
    if (result.kind === "TAILORED") expect(result.file.buffer.equals(Buffer.from((await storage.get(key ?? "")) ?? []))).toBe(true);
    expect((await getTailoringState(t.db, ids.userId, ids.applicationId))?.resumeUsed).toBe("TAILORED");
    expect((await listAutoTailored(t.db, ids.userId, [ids.applicationId])).get(ids.applicationId)).toBe(row?.id);
    expect((await listAutoTailored(t.db, other.userId, [ids.applicationId])).size).toBe(0);
    // Reused by a later run through the ordinary approved path.
    expect((await api.approvedResume(ids.userId, ids.applicationId))?.name).toBe("resume.pdf");

    // The user's own review takes the automatic mark away.
    await reviewTailored(t.db, storage, { userId: ids.userId, applicationId: ids.applicationId, id: row?.id ?? "", edits: {}, approve: true });
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).toMatchObject({ autoApproved: false });
  });

  it("does nothing for someone else's application", async () => {
    const ids = await seed();
    const other = await seed();
    const { api } = tailoring();
    expect(await api.tailorNow(other.userId, ids.applicationId, posting, signal())).toEqual({ kind: "DEFAULT", reason: "NO_PROFILE" });
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).toBeNull();
    expect(await notes(ids.applicationId)).toEqual([]);
  });

  it("keeps the draft and uses the normal resume on any lint finding", async () => {
    const ids = await seed();
    // A warning only: entry w1 keeps the user's own bullet, which names no technology.
    await t.db.update(candidateProfiles).set({ resumeData: sampleResume });
    const { api } = tailoring({ reply: sampleReply("Reduced CI time from 20 to 8 min with Playwright", []) });
    expect(await api.tailorNow(ids.userId, ids.applicationId, posting, signal())).toEqual({ kind: "DEFAULT", reason: "LINT_FINDING" });
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).toMatchObject({ status: "DRAFT", autoApproved: false });
    expect(await getApprovedFileKey(t.db, ids.userId, ids.applicationId)).toBeNull();
    expect(await getTailoringState(t.db, ids.userId, ids.applicationId)).toMatchObject({ resumeUsed: "ORIGINAL", generation: "AUTO_LINT_FINDING" });
    expect(await notes(ids.applicationId)).toEqual(["Used your normal resume: LINT_FINDING"]);
    // A retry does not overwrite the draft the user may be editing.
    expect(await api.tailorNow(ids.userId, ids.applicationId, posting, signal())).toEqual({ kind: "DEFAULT", reason: "DRAFT_WAITING" });
    await rejectTailored(t.db, ids.userId, ids.applicationId);
    expect(await api.tailorNow(ids.userId, ids.applicationId, posting, signal())).toEqual({ kind: "DEFAULT", reason: "CHOSE_ORIGINAL" });
  });

  it("times out, uses the normal resume and queues an ordinary draft", async () => {
    const ids = await seed();
    const { api, queue } = tailoring({ hang: true, timeoutMs: 150 });
    expect(await api.tailorNow(ids.userId, ids.applicationId, posting, signal())).toEqual({ kind: "DEFAULT", reason: "TIMEOUT" });
    expect(queue.add).toHaveBeenCalledOnce();
    expect(await getApprovedFileKey(t.db, ids.userId, ids.applicationId)).toBeNull();
    expect(await notes(ids.applicationId)).toEqual(["Used your normal resume: TIMEOUT"]);
  });

  it("uses the normal resume when the AI caps are used up", async () => {
    const ids = await seed();
    const { api, sent } = tailoring({ env: { AI_DAILY_CALL_CAP: 0 } });
    expect(await api.tailorNow(ids.userId, ids.applicationId, posting, signal())).toEqual({ kind: "DEFAULT", reason: "AI_CAP" });
    expect(sent.sent).toHaveLength(0);
  });

  it("refuses a page too short to be a description, and a setting switched off meanwhile", async () => {
    const ids = await seed();
    expect(await tailoring().api.tailorNow(ids.userId, ids.applicationId, "Sign in", signal())).toEqual({ kind: "DEFAULT", reason: "NO_POSTING" });
    await saveTailorSettings(t.db, ids.userId, { tailorResume: true, autoUse: false });
    expect(await tailoring().api.tailorNow(ids.userId, ids.applicationId, posting, signal())).toEqual({ kind: "DEFAULT", reason: "NOT_APPROVED" });
    expect(await getApprovedFileKey(t.db, ids.userId, ids.applicationId)).toBeNull();
  });
});
