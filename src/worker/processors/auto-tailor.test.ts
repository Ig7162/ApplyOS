import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applicationEvents, candidateProfiles } from "@/db/schema";
import {
  approvedNeedsReading,
  getApprovedFileKey,
  getLatestTailored,
  getTailoringState,
  getTailorSubject,
  isTailorAutoUse,
  listAutoTailored,
  rejectTailored,
  saveResumeFacts,
  saveTailorSettings,
  setTailoringEnabled,
} from "@/db/tailored-resumes";
import { assembleTailored, parseTailorReply } from "@/domain/resume-tailor";
import { sampleFacts, samplePosting, sampleResume } from "@/domain/resume-test-data";
import { LocalDiskStorage } from "@/lib/storage";
import { reviewTailored, saveNewDraft } from "@/lib/tailored-resume-service";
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
    expect(result).toMatchObject({ kind: "TAILORED", readFirst: false });
    expect(await approvedNeedsReading(t.db, ids.userId, ids.applicationId)).toBe(false);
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

  const replyWith = (w0: string, skills: string[] = ["TypeScript"]) =>
    JSON.stringify({
      experience: [
        { id: "w0", bullets: [{ source: 0, text: w0 }] },
        { id: "w1", bullets: [{ source: 0, text: "Built a TypeScript menu site for 300 users" }] },
      ],
      projects: [],
      skills: [{ name: "Languages", keywords: skills }],
    });
  const profileOf = (w0: string, w1: string) =>
    ({ ...sampleResume, work: [{ ...sampleResume.work[0]!, highlights: [w0] }, { ...sampleResume.work[1]!, highlights: [w1] }] });
  const texts = async (ids: { userId: string; applicationId: string }) =>
    (await getLatestTailored(t.db, ids.userId, ids.applicationId))?.content.experience.flatMap((e) => e.bullets.map((b) => b.text));
  const run = (ids: { userId: string; applicationId: string }, opts: Parameters<typeof tailoring>[0] = {}) =>
    tailoring(opts).api.tailorNow(ids.userId, ids.applicationId, posting, signal());
  /** A draft as the queued job or an earlier run left it: stored, never touched. */
  async function oldDraft(ids: { userId: string; applicationId: string }, reply: string) {
    const subject = (await getTailorSubject(t.db, ids.userId, ids.applicationId))!;
    const content = assembleTailored(subject.source, parseTailorReply(reply));
    return saveNewDraft(t.db, storage, { ...ids, content, subject, posting });
  }

  it("uses a draft whose only warnings ask for a metric the source does not have", async () => {
    const ids = await seed();
    await t.db.update(candidateProfiles).set({ resumeData: profileOf("Worked on CI with Playwright and GitHub Actions", "Built a TypeScript menu site") });
    const reply = replyWith("Reduced CI time from 20 to 8 min with Playwright and GitHub Actions").replace(" for 300 users", "");
    expect(await run(ids, { reply })).toMatchObject({ kind: "TAILORED", readFirst: true });
    expect(await approvedNeedsReading(t.db, ids.userId, ids.applicationId)).toBe(true);
    const row = await getLatestTailored(t.db, ids.userId, ids.applicationId);
    // The user's own approval clears the hold.
    await reviewTailored(t.db, storage, { ...ids, id: row!.id, edits: {}, approve: true });
    expect(await approvedNeedsReading(t.db, ids.userId, ids.applicationId)).toBe(false);
    expect(row?.lint.issues.map((i) => i.code)).toEqual(["missing_metric"]);
    expect(row).toMatchObject({ status: "APPROVED", autoApproved: true });
  });

  it("restores a bullet with an invented number and uses the rest", async () => {
    const ids = await seed();
    await t.db.update(candidateProfiles).set({ resumeData: profileOf("Built CI with Playwright and GitHub Actions", "Built a TypeScript site for 300 users") });
    const reply = replyWith("Automated CI with Playwright and GitHub Actions, saving 40%", ["TypeScript", "Kubernetes"]);
    expect(await run(ids, { reply })).toMatchObject({ kind: "TAILORED", readFirst: true });
    expect(await texts(ids)).toEqual(["Built CI with Playwright and GitHub Actions", "Built a TypeScript menu site for 300 users"]);
    const row = await getLatestTailored(t.db, ids.userId, ids.applicationId);
    expect(row?.content.experience[0]?.bullets[0]?.restored).toBe(true);
    expect(row?.content.skills.flatMap((s) => s.keywords)).toEqual(["TypeScript"]);
    expect(row?.lint.issues.filter((i) => i.severity === "error")).toEqual([]);
  });

  it("is not worth using when repair puts everything back", async () => {
    const ids = await seed();
    const reply = replyWith("Automated CI with Playwright and GitHub Actions, saving 40%").replace("menu site for 300 users", "menu site for 9000 users");
    expect(await run(ids, { reply })).toEqual({ kind: "DEFAULT", reason: "NO_CHANGE" });
    expect(await getApprovedFileKey(t.db, ids.userId, ids.applicationId)).toBeNull();
    expect(await notes(ids.applicationId)).toEqual(["Used your normal resume: tailoring changed nothing worth using"]);
  });

  it("does not use a resume that repair cannot fix, and leaves the draft", async () => {
    const ids = await seed();
    await t.db.update(candidateProfiles).set({ resumeData: profileOf("Built CI with Playwright and GitHub Actions", "Accomplishing a TypeScript menu site for 300 users") });
    const reply = replyWith("Automated CI with Playwright and GitHub Actions").replace("Built a TypeScript menu", "Accomplishing a TypeScript menu");
    expect(await run(ids, { reply })).toEqual({ kind: "DEFAULT", reason: "STYLE" });
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).toMatchObject({ status: "DRAFT", autoApproved: false });
    expect(await getTailoringState(t.db, ids.userId, ids.applicationId)).toMatchObject({ resumeUsed: "ORIGINAL", generation: "AUTO_STYLE" });
    await rejectTailored(t.db, ids.userId, ids.applicationId);
    expect(await run(ids)).toEqual({ kind: "DEFAULT", reason: "CHOSE_ORIGINAL" });
  });

  it("uses an untouched earlier draft on a rerun, without the model", async () => {
    const ids = await seed();
    const before = await oldDraft(ids, cleanReply);
    const { api, sent } = tailoring();
    expect(await api.tailorNow(ids.userId, ids.applicationId, posting, signal())).toMatchObject({ kind: "TAILORED", readFirst: true });
    expect(sent.sent).toHaveLength(0);
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).toMatchObject({ id: before.id, status: "APPROVED", autoApproved: true });
    expect(await storage.get(before.fileKey)).toBeNull();
  });

  it("leaves an edited draft alone, even when the edit was taken back", async () => {
    const ids = await seed();
    const draft = await oldDraft(ids, cleanReply);
    await reviewTailored(t.db, storage, { ...ids, id: draft.id, edits: {}, approve: false });
    expect(await run(ids)).toEqual({ kind: "DEFAULT", reason: "DRAFT_WAITING" });
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).toMatchObject({ status: "DRAFT", autoApproved: false });
  });

  it("does not use an earlier draft after the profile changed under it", async () => {
    const ids = await seed();
    await oldDraft(ids, cleanReply);
    await t.db.update(candidateProfiles).set({ resumeData: profileOf("Built something else with Playwright", "Built a TypeScript menu site for 300 users") });
    expect(await run(ids)).toEqual({ kind: "DEFAULT", reason: "DRAFT_OUTDATED" });
  });

  it("lets an edit made while it was checking win", async () => {
    const ids = await seed();
    const draft = await oldDraft(ids, cleanReply);
    const get = storage.get.bind(storage);
    // The candidate file is read just before approval: edit in that gap.
    const spy = vi.spyOn(storage, "get").mockImplementationOnce(async (key) => {
      await reviewTailored(t.db, storage, { ...ids, id: draft.id, edits: { "w0:0": "Reduced CI time from 20 to 8 min with Playwright" }, approve: false });
      return get(key);
    });
    expect(await run(ids)).toEqual({ kind: "DEFAULT", reason: "NOT_APPROVED" });
    spy.mockRestore();
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).toMatchObject({ status: "DRAFT", autoApproved: false });
    expect((await texts(ids))?.[0]).toBe("Reduced CI time from 20 to 8 min with Playwright");
  });

  it("times out, uses the normal resume and queues an ordinary draft", async () => {
    const ids = await seed();
    const { api, queue } = tailoring({ hang: true, timeoutMs: 150 });
    expect(await api.tailorNow(ids.userId, ids.applicationId, posting, signal())).toEqual({ kind: "DEFAULT", reason: "TIMEOUT" });
    expect(queue.add).toHaveBeenCalledOnce();
    expect(await getApprovedFileKey(t.db, ids.userId, ids.applicationId)).toBeNull();
    expect(await notes(ids.applicationId)).toEqual(["Used your normal resume: tailoring took too long"]);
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
