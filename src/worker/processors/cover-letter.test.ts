import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import type { Queue } from "bullmq";
import { autoApproveLetter, getCoverLetter, getCoverSubject, saveCoverSettings, saveNewLetter } from "@/db/cover-letters";
import { applicationTailoring, candidateProfiles, userSettings } from "@/db/schema";
import { DEFAULT_COVER_SETTINGS, type CoverLetterSettings } from "@/domain/cover-letter";
import type { RunSignal } from "@/queue/signals";
import { lintFor, reviewLetter } from "@/lib/cover-letter-service";
import { loadCoverView } from "@/lib/cover-letter-view";
import { renderLetterPdf } from "@/lib/resume-pdf";
import { createTestDb, seedApplication } from "@/test/pglite";
import type { AiRuntime } from "../ai/session";
import { createRunCoverLetters, processCoverLetter, type CoverDeps } from "./cover-letter";
import { COVER_MANUAL_MESSAGE, setCoverLetterForUser } from "./cover-letter-set";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const resumeData = {
  schemaVersion: 1 as const,
  basics: { fullName: "Zelda Quimby", email: "zelda.q@example.test", phone: "910-555-0188", location: { city: "Wilmington", region: "NC", country: "US" }, links: [] },
  work: [{ company: "Acme Widgets", title: "Software Intern", startDate: "2026-06", endDate: null, highlights: ["Built a build pipeline in TypeScript that cut release time by 40%"] }],
  education: [], skills: [], certifications: [], projects: [],
};

const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() } as unknown as CoverDeps["log"];
function redis() {
  const counts = new Map<string, number>();
  return {
    get: async () => null,
    set: async () => "OK",
    incr: async (k: string) => counts.set(k, (counts.get(k) ?? 0) + 1).get(k)!,
    expire: async () => 1,
  } as unknown as CoverDeps["redis"];
}
function ai(replies: string[]) {
  const ask = vi.fn(async () => ({ ok: true as const, text: replies.shift() ?? "nope", provider: "gemini" }));
  return { ask, runtime: { createSession: () => ({ ask }) } as unknown as AiRuntime };
}

async function seed(settings: Partial<CoverLetterSettings> = {}) {
  const ids = await seedApplication(t.db, { company: "Globex", role: "Software Engineer" });
  const { app, user } = ids;
  const userId = user!.id;
  await t.db.update(candidateProfiles).set({ resumeData }).where(eq(candidateProfiles.userId, userId));
  await saveCoverSettings(t.db, userId, { ...DEFAULT_COVER_SETTINGS, ...settings });
  return { userId, applicationId: app!.id };
}

const deps = (runtime: AiRuntime | null = null): CoverDeps => ({ db: t.db, redis: redis(), ai: runtime, log });

async function written(id: { userId: string; applicationId: string }, text: string) {
  const subject = (await getCoverSubject(t.db, id.userId, id.applicationId))!;
  await t.db.execute(`insert into cover_letters (user_id, application_id) values ('${id.userId}', '${id.applicationId}') on conflict do nothing`);
  const content = { text, modelText: text, source: "AI" as const, confirmations: [] };
  return (await saveNewLetter(t.db, { ...id, content, lint: lintFor(content, subject), expectedVersion: 0 }))!;
}

describe("writing", () => {
  it("asks once more after a refused reply, then falls back to the template", async () => {
    const id = await seed();
    const bad = JSON.stringify({ paragraphs: ["I know Kubernetes.", "I ran 900 servers.", "Thanks."] });
    const model = ai([bad, bad]);
    await processCoverLetter({ data: { ...id } }, deps(model.runtime));
    expect(model.ask).toHaveBeenCalledTimes(2);
    const row = (await getCoverLetter(t.db, id.userId, id.applicationId))!;
    expect(row.content!.source).toBe("TEMPLATE");
    expect(row.content!.text).not.toMatch(/Kubernetes|900|example\.test|555/);
    expect(row).toMatchObject({ status: "DRAFT", generation: null });
  });

  it("caps writing at 20 a day and keeps a letter the user has unless asked to rewrite", async () => {
    const id = await seed();
    const shared = deps(ai([]).runtime);
    await processCoverLetter({ data: { ...id } }, shared);
    const first = (await getCoverLetter(t.db, id.userId, id.applicationId))!;
    await processCoverLetter({ data: { ...id } }, shared);
    expect((await getCoverLetter(t.db, id.userId, id.applicationId))!.version).toBe(first.version);
    for (let i = 0; i < 20; i++) await processCoverLetter({ data: { ...id, rewrite: true } }, shared);
    expect((await getCoverLetter(t.db, id.userId, id.applicationId))!.generation).toBe("TOO_MANY_TODAY");
  });
});

describe("approval and automatic use", () => {
  it("is owner scoped, versioned and blocked by errors", async () => {
    const id = await seed();
    const version = await written(id, "I know Kubernetes well.");
    const other = await seed();
    expect(await reviewLetter(t.db, { userId: other.userId, applicationId: id.applicationId, expectedVersion: version, action: "approve" })).toEqual({ ok: false, reason: "NOT_FOUND" });
    expect(await reviewLetter(t.db, { ...id, expectedVersion: version, action: "approve" })).toEqual({ ok: false, reason: "ERRORS" });
    expect(await reviewLetter(t.db, { ...id, expectedVersion: version - 1, text: "x" })).toEqual({ ok: false, reason: "CHANGED" });
    const ok = await reviewLetter(t.db, { ...id, expectedVersion: version, confirm: { sentence: "I know Kubernetes well.", code: "UNSUPPORTED_TECH" }, action: "approve" });
    expect(ok).toMatchObject({ ok: true });
    expect((await getCoverLetter(t.db, id.userId, id.applicationId))!.status).toBe("APPROVED");
  });

  it("auto-approves only with the setting on and no finding at all", async () => {
    const off = await seed();
    const v1 = await written(off, "I enjoy building tools.");
    expect(await autoApproveLetter(t.db, off.userId, off.applicationId, v1)).toBe(false);
    const warned = await seed({ autoUse: true });
    const v2 = await written(warned, "word ".repeat(450));
    expect(await autoApproveLetter(t.db, warned.userId, warned.applicationId, v2)).toBe(false);
    const clean = await seed({ autoUse: true });
    const v3 = await written(clean, "I enjoy building tools.");
    expect(await autoApproveLetter(t.db, clean.userId, clean.applicationId, v3)).toBe(true);
    expect((await getCoverLetter(t.db, clean.userId, clean.applicationId))!.autoApproved).toBe(true);
  });
});

describe("a run's cover letter field", () => {
  const source = async (id: { userId: string; applicationId: string }, add = vi.fn(async () => undefined)) =>
    ({
      add,
      source: await createRunCoverLetters({ ...deps(), queue: { add } as unknown as Queue }).forRun(id.userId, id.applicationId, { signal: new AbortController().signal, posting: () => "" }),
    });

  it("is off when switched off", async () => {
    expect((await source(await seed({ mode: "off" }))).source).toBeNull();
  });
  it("skips an optional field when_required, and queues a draft for a required one", async () => {
    const id = await seed();
    const s = await source(id);
    expect(await s.source!.forField({ required: false })).toEqual({ kind: "SKIP" });
    expect(s.add).not.toHaveBeenCalled();
    expect(await s.source!.forField({ required: true })).toEqual({ kind: "MISSING" });
    expect(s.add).toHaveBeenCalledTimes(1);
  });
  it("uses only an approved letter, and marks an unread one", async () => {
    const id = await seed({ mode: "always_when_offered" });
    const version = await written(id, "I enjoy building tools.");
    const s = await source(id);
    expect(await s.source!.forField({ required: false })).toEqual({ kind: "SKIP" });
    await reviewLetter(t.db, { ...id, expectedVersion: version, action: "approve" });
    const answer = await s.source!.forField({ required: false });
    expect(answer).toMatchObject({ kind: "USE", letter: { text: "I enjoy building tools.", aiUnread: false } });
  });
  it("writes inline with automatic use", async () => {
    const id = await seed({ autoUse: true });
    const s = await source(id);
    // No provider: the template is a finding, so it is never used unread.
    expect(await s.source!.forField({ required: true })).toEqual({ kind: "MISSING" });
    expect((await getCoverLetter(t.db, id.userId, id.applicationId))!.status).toBe("DRAFT");
    await t.db.delete(applicationTailoring);
  });
});

describe("SET_COVER_LETTER", () => {
  async function waiting() {
    const id = await seed();
    const version = await written(id, "I enjoy building tools.");
    await reviewLetter(t.db, { ...id, expectedVersion: version, action: "approve" });
    await t.db.execute(`update applications set status = 'AWAITING_HUMAN', attempt_count = 1, started_at = now(), human_action_reason = 'UNKNOWN_FIELD' where id = '${id.applicationId}'`);
    const row = (await getCoverLetter(t.db, id.userId, id.applicationId))!;
    const request: Extract<RunSignal, { kind: "SET_COVER_LETTER" }> = { kind: "SET_COVER_LETTER", coverLetterId: row.id, version: row.version, attempt: 1, actor: "USER", userId: id.userId, at: new Date().toISOString() };
    return { ...id, request };
  }
  const report = () => ({ replace: vi.fn(), flush: vi.fn(async () => undefined) }) as unknown as Parameters<typeof setCoverLetterForUser>[0]["report"];
  const run = (w: Awaited<ReturnType<typeof waiting>>, over: Partial<Parameters<typeof setCoverLetterForUser>[0]> = {}) =>
    setCoverLetterForUser({ db: t.db, redis: { get: async () => null }, userId: w.userId, applicationId: w.applicationId, attempt: 1, request: w.request, report: report(), signal: new AbortController().signal, log, ...over });

  it("hands the approved letter to the handoff's own setter", async () => {
    const w = await waiting();
    const set = vi.fn(async () => ({ status: "REPLACED" as const, field: { label: "Cover Letter", kind: "file" as const, required: true } }));
    expect(await run(w, { set })).toBe("SET");
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ text: "I enjoy building tools.", file: expect.objectContaining({ mimeType: "application/pdf" }) }));
    expect((await getCoverLetter(t.db, w.userId, w.applicationId))!.formState).toBe("ON_FORM");
  });
  it("refuses a wrong user, attempt, version or an unapproved letter, and waits while the user types", async () => {
    const w = await waiting();
    const set = vi.fn();
    for (const request of [{ ...w.request, userId: crypto.randomUUID() }, { ...w.request, attempt: 2 }, { ...w.request, version: 99 }]) {
      expect(await run(w, { set, request })).toBe("REFUSED");
    }
    expect(await run(w, { set, redis: { get: async () => String(Date.now()) } })).toBe("BUSY");
    await reviewLetter(t.db, { userId: w.userId, applicationId: w.applicationId, expectedVersion: w.request.version, text: "Edited." });
    expect(await run(w, { set })).toBe("REFUSED");
    expect(set).not.toHaveBeenCalled();
  });
  it("says so when this handoff cannot take it", async () => {
    const w = await waiting();
    expect(await run(w)).toBe("FAILED");
    const events = await t.db.execute(`select message from application_events where application_id = '${w.applicationId}'`);
    expect(JSON.stringify(events.rows)).toContain(COVER_MANUAL_MESSAGE);
  });
});

describe("PDF and demo mode", () => {
  it("renders one page", async () => {
    const out = await renderLetterPdf(`Dear Hiring Team,\n\n${"A plain sentence about work. ".repeat(60)}\n\nSincerely,\nZelda Quimby`, resumeData.basics, { contact: true });
    expect(out.pages).toBe(1);
    expect(Buffer.from(out.bytes).subarray(0, 5).toString()).toBe("%PDF-");
  });
  it("masks the card and makes it read only", async () => {
    const id = await seed();
    await written(id, "My name is Zelda Quimby.\n\nI interned at Acme Widgets. Call 910-555-0188.");
    expect((await loadCoverView(t.db, id.userId, id.applicationId))!.text).toContain("Zelda");
    await t.db.update(userSettings).set({ demoMode: true }).where(eq(userSettings.userId, id.userId));
    const view = (await loadCoverView(t.db, id.userId, id.applicationId))!;
    expect(view.readOnly).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/Zelda|Quimby|555-0188/);
  });
});
