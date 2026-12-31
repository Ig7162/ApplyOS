import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Queue } from "bullmq";
import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { candidateProfiles } from "@/db/schema";
import { getApprovedFileKey, getLatestTailored, getTailoringState, saveResumeFacts, setTailoringEnabled, setTailoringState } from "@/db/tailored-resumes";
import { sampleFacts, samplePosting, sampleReply, sampleResume } from "@/domain/resume-test-data";
import { renderResumePdf } from "@/lib/resume-pdf";
import { LocalDiskStorage } from "@/lib/storage";
import { reviewTailored } from "@/lib/tailored-resume-service";
import { createTestDb, seedApplication } from "@/test/pglite";
import { createAiRuntime } from "../ai/session";
import { aiEnv, completion, fakeClock, fakeCounters, fakeFetch } from "../ai/test-fakes";
import { createRunTailoring, processResumeTailor } from "./resume-tailor";

let t: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
let storage: LocalDiskStorage;
beforeAll(async () => {
  t = await createTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "tailor-"));
  storage = new LocalDiskStorage(dir);
});
afterAll(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});

async function seed() {
  const s = await seedApplication(t.db);
  await t.db.update(candidateProfiles).set({ resumeData: sampleResume }).where(eq(candidateProfiles.id, s.profile.id));
  await saveResumeFacts(t.db, s.user.id, sampleFacts);
  return { userId: s.user.id, applicationId: s.app.id };
}
const runtime = (reply: string) => createAiRuntime(aiEnv(), { fetch: fakeFetch(() => completion(reply)).fetch, redis: fakeCounters(), clock: fakeClock() });
const deps = (reply: string) => ({ db: t.db, storage, ai: runtime(reply), fetcher: null, log: pino({ level: "silent" }) });
const queue = () => ({ add: vi.fn(async () => ({})) });

describe("tailored resume flow", () => {
  it("renders a readable single-page PDF", async () => {
    const source = (await import("@/domain/resume-test-data")).sampleSource();
    const pdf = await renderResumePdf({ experience: [], projects: [], skills: [{ name: "Languages", keywords: ["TypeScript"] }], education: [] }, source.basics);
    expect(pdf.pages).toBe(1);
    expect(pdf.bytes.length).toBeGreaterThan(500);
    expect((await PDFDocument.load(pdf.bytes)).getTitle()).toBe("Jane Doe - Resume");
  });

  it("drafts, then uploads only after approval", async () => {
    const ids = await seed();
    await setTailoringState(t.db, ids.userId, ids.applicationId, { postingText: samplePosting });
    const reply = sampleReply("Reduced CI time from 20 to 8 min with Playwright and GitHub Actions", ["CI/CD"]);
    await processResumeTailor({ data: ids }, deps(reply));

    const draft = await getLatestTailored(t.db, ids.userId, ids.applicationId);
    expect(draft?.status).toBe("DRAFT");
    const tailoring = createRunTailoring({ db: t.db, storage, queue: queue() as unknown as Queue });
    await setTailoringEnabled(t.db, ids.userId, true);
    expect(await tailoring.approvedResume(ids.userId, ids.applicationId)).toBeNull();
    expect((await getTailoringState(t.db, ids.userId, ids.applicationId))?.resumeUsed).toBe("ORIGINAL");

    const approve = { userId: ids.userId, applicationId: ids.applicationId, id: draft?.id ?? "", edits: {}, approve: true };
    expect(await reviewTailored(t.db, storage, approve)).toEqual({ ok: true });
    const file = await tailoring.approvedResume(ids.userId, ids.applicationId);
    const key = await getApprovedFileKey(t.db, ids.userId, ids.applicationId);
    expect(file?.name).toBe("resume.pdf");
    expect(file?.resume).toEqual({ key, tailored: true });
    expect(file?.buffer.equals(Buffer.from((await storage.get(key ?? "")) ?? []))).toBe(true);
    expect((await getTailoringState(t.db, ids.userId, ids.applicationId))?.resumeUsed).toBe("TAILORED");
  });

  it("refuses to approve an invented number and hides rows from other users", async () => {
    const ids = await seed();
    const other = await seed();
    await setTailoringState(t.db, ids.userId, ids.applicationId, { postingText: samplePosting });
    await processResumeTailor({ data: ids }, deps(sampleReply("Reduced costs by 45% with Playwright", [])));
    const draft = await getLatestTailored(t.db, ids.userId, ids.applicationId);
    const review = { applicationId: ids.applicationId, id: draft?.id ?? "", edits: {}, approve: true };
    expect(await reviewTailored(t.db, storage, { ...review, userId: ids.userId })).toEqual({ ok: false, reason: "ERRORS" });
    expect(await getApprovedFileKey(t.db, ids.userId, ids.applicationId)).toBeNull();
    expect(await reviewTailored(t.db, storage, { ...review, userId: other.userId })).toEqual({ ok: false, reason: "NOT_FOUND" });
    expect(await getLatestTailored(t.db, other.userId, ids.applicationId)).toBeNull();
    expect(await setTailoringState(t.db, other.userId, ids.applicationId, { postingText: "x" })).toBe(false);
  });

  it("records a code when the model output is unusable", async () => {
    const ids = await seed();
    await setTailoringState(t.db, ids.userId, ids.applicationId, { postingText: samplePosting });
    await processResumeTailor({ data: ids }, deps("garbage"));
    expect((await getTailoringState(t.db, ids.userId, ids.applicationId))?.generation).toBe("INVALID_OUTPUT");
    expect(await getLatestTailored(t.db, ids.userId, ids.applicationId)).toBeNull();
  });

  it("queues a draft from a run only when the setting is on", async () => {
    const ids = await seed();
    const q = queue();
    const tailoring = createRunTailoring({ db: t.db, storage, queue: q as unknown as Queue });
    await tailoring.captured(ids.userId, ids.applicationId, samplePosting);
    expect(q.add).not.toHaveBeenCalled();
    await setTailoringEnabled(t.db, ids.userId, true);
    await tailoring.captured(ids.userId, ids.applicationId, samplePosting);
    expect(q.add).toHaveBeenCalledOnce();
  });
});
