import { and, eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { getRunReport } from "@/db/run-reports";
import { applicationEvents, applications } from "@/db/schema";
import { getLatestTailored, getTailoringState, insertDraft, updateTailored } from "@/db/tailored-resumes";
import { newResumeKey } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import type { FileUpload, ResumeSwap } from "../automation/types";
import { createReportBuffer } from "./report-buffer";
import { keptResumeMessage, manualSwapMessage, SWAPPED_MESSAGE, swapResume } from "./resume-swap";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

const log = pino({ level: "silent" });
const file: FileUpload = { name: "resume.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF") };

async function seed(status: "DRAFT" | "APPROVED") {
  const s = await seedApplication(t.db);
  const ids = { userId: s.user.id, applicationId: s.app.id };
  await t.db.update(applications).set({ status: "AWAITING_HUMAN", humanActionReason: "FINAL_REVIEW", startedAt: new Date() }).where(eq(applications.id, s.app.id));
  await t.db.insert(applicationEvents).values({ applicationId: s.app.id, fromStatus: "RUNNING", toStatus: "AWAITING_HUMAN", actor: "WORKER", message: "Review it" });
  const content = { experience: [], projects: [], skills: [], education: [] };
  const lint = { issues: [], keywords: { used: [], unused: [], missing: [] }, wordCount: 0 };
  const fileKey = newResumeKey(ids.userId, "pdf");
  await insertDraft(t.db, { ...ids, content, lint, fileKey });
  const row = await getLatestTailored(t.db, ids.userId, ids.applicationId);
  if (!row) throw new Error("no draft");
  if (status === "APPROVED") await updateTailored(t.db, { ...ids, id: row.id, content, lint, fileKey, status });
  const report = createReportBuffer({ db: t.db, ...ids, attempt: 0, log, keyring: () => null });
  return { ...ids, tailoredResumeId: row.id, fileKey, report };
}

function run(s: Awaited<ReturnType<typeof seed>>, result: ResumeSwap | "NO_HOOK", over: Partial<Parameters<typeof swapResume>[0]> = {}) {
  const loadResume = vi.fn(async () => file);
  const replace = vi.fn(async () => result as ResumeSwap);
  const done = swapResume({
    db: t.db, userId: s.userId, applicationId: s.applicationId, tailoredResumeId: s.tailoredResumeId, company: "Acme", report: s.report,
    loadResume, ...(result === "NO_HOOK" ? {} : { replace }), signal: new AbortController().signal, log, ...over,
  });
  return { done, loadResume, replace };
}

const notes = async (applicationId: string) =>
  (await t.db.select({ m: applicationEvents.message }).from(applicationEvents)
    .where(and(eq(applicationEvents.applicationId, applicationId), eq(applicationEvents.fromStatus, "AWAITING_HUMAN")))).map((r) => r.m);
const used = async (s: { userId: string; applicationId: string }) => (await getTailoringState(t.db, s.userId, s.applicationId))?.resumeUsed ?? null;
const entries = async (s: { userId: string; applicationId: string }) => {
  const r = await getRunReport(t.db, s.userId, s.applicationId, null);
  return r?.readable ? [...r.view.filled, ...r.view.needsYou] : [];
};

describe("swapResume", () => {
  it("puts the approved PDF on the form and records it, keeping the handoff message", async () => {
    const s = await seed("APPROVED");
    const r = run(s, { status: "REPLACED", label: "Resume/CV" });
    await r.done;
    expect(r.loadResume).toHaveBeenCalledWith(s.fileKey);
    expect(r.replace).toHaveBeenCalledWith(file);
    expect(await used(s)).toBe("SWAPPED");
    expect(await notes(s.applicationId)).toEqual([SWAPPED_MESSAGE]);
    expect((await entries(s)).map((e) => [e.label, e.outcome])).toEqual([["Resume/CV", "FILLED"]]);
    expect(s.report.entries()[0]?.from?.file).toEqual({ tailored: true, key: s.fileKey, company: "Acme" });
    expect((await getOwnedLiveSummary(t.db, s.userId, s.applicationId))?.humanActionDetail).toBe("Review it");
  });

  it("is only a note while the normal resume is still on the form", async () => {
    const normal = { label: "Resume/CV", kind: "file", required: true, outcome: "FILLED", source: "profile", value: "cv.pdf" } as const;
    for (const [emptied, outcome, message] of [[false, "SKIPPED", keptResumeMessage("resume.pdf")], [true, "NEEDS_YOU", manualSwapMessage("resume.pdf")]] as const) {
      const s = await seed("APPROVED");
      s.report.add({ ...normal });
      await run(s, { status: "UNAVAILABLE", emptied }).done;
      expect(s.report.entries().map((e) => e.outcome)).toEqual(["FILLED", outcome]);
      expect(await notes(s.applicationId)).toEqual([message]);
      expect(await used(s)).toBe("SWAP_FAILED");
    }
  });

  it.each([{ status: "UNAVAILABLE" } as ResumeSwap, "NO_HOOK" as const])("asks for a manual upload when it cannot swap (%o)", async (result) => {
    const s = await seed("APPROVED");
    await run(s, result).done;
    expect(await used(s)).toBe("SWAP_FAILED");
    expect(await notes(s.applicationId)).toEqual([manualSwapMessage("resume.pdf")]);
    expect((await entries(s)).map((e) => e.label)).toEqual([manualSwapMessage("resume.pdf")]);
  });

  it("refuses a draft, another application's resume and another user", async () => {
    const draft = await seed("DRAFT");
    const approved = await seed("APPROVED");
    const other = await seed("APPROVED");
    for (const r of [
      run(draft, { status: "REPLACED" }),
      run(approved, { status: "REPLACED" }, { tailoredResumeId: other.tailoredResumeId }),
      run(approved, { status: "REPLACED" }, { userId: other.userId }),
    ]) {
      await r.done;
      expect(r.loadResume).not.toHaveBeenCalled();
      expect(r.replace).not.toHaveBeenCalled();
    }
    expect(await notes(approved.applicationId)).toEqual([]);
  });
});
