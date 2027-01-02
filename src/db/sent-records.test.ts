import { eq } from "drizzle-orm";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { reportEntry } from "@/domain/fill-report";
import { loadEeoKeyring } from "@/lib/eeo-crypto";
import { LocalDiskStorage, newResumeKey } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import { applications, applicationTailoring, sentRecords } from "./schema";
import { saveRunReport } from "./run-reports";
import { deleteSentRecord, getSentRecord, recordSent, reencryptSentRecords, sweepSentRecords } from "./sent-records";

let t: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
let storage: LocalDiskStorage;
const keyring = loadEeoKeyring({ EEO_ENCRYPTION_KEY: "a".repeat(64) })!;
beforeAll(async () => {
  t = await createTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "sent-"));
  storage = new LocalDiskStorage(dir);
});
afterAll(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});

async function submitted(withReport = true, reportKey: typeof keyring | null = keyring) {
  const s = await seedApplication(t.db);
  const userId = s.user.id;
  const key = newResumeKey(userId, "pdf");
  await storage.put(key, new TextEncoder().encode("%PDF-1"));
  await t.db.update(applications).set({ status: "SUBMITTED", submittedAt: new Date("2027-01-01T10:00:00Z") }).where(eq(applications.id, s.app.id));
  await t.db.insert(applicationTailoring).values({ applicationId: s.app.id, userId, postingText: "We build things." });
  if (withReport) {
    await saveRunReport(t.db, {
      userId, applicationId: s.app.id, attempt: 0,
      entries: [
        reportEntry({ label: "School", kind: "text", required: true, outcome: "FILLED", source: "profile", value: "UNCW" }),
        reportEntry({ label: "Gender", kind: "select", required: false, outcome: "FILLED", source: "eeo", value: "x" }),
        reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile", value: "r.pdf", from: { file: { tailored: false, key } } }),
      ],
    }, reportKey);
  }
  return { userId, id: s.app.id, key };
}

describe("sent records", () => {
  it("keeps the answers encrypted, its own copy of the resume and the post", async () => {
    const a = await submitted();
    expect(await recordSent(t.db, storage, keyring, a.userId, a.id)).toBe(true);
    const [row] = await t.db.select().from(sentRecords).where(eq(sentRecords.applicationId, a.id));
    expect(JSON.stringify(row)).not.toContain("UNCW");
    expect(row!.resumeKey).toMatch(new RegExp(`^sent/${a.userId}/`));
    await storage.delete(a.key);
    expect(await storage.get(row!.resumeKey!)).not.toBeNull();
    const view = await getSentRecord(t.db, a.userId, a.id, keyring);
    expect(view).toMatchObject({ state: "kept", posting: "We build things.", resume: { tailored: false } });
    expect(view.state === "kept" && view.answers?.answers.map((x) => x.label)).toEqual(["School", "Resume"]);
  });

  it("is the owner's only, and never for an application not submitted", async () => {
    const a = await submitted();
    const other = await submitted();
    expect(await recordSent(t.db, storage, keyring, other.userId, a.id)).toBe(false);
    await recordSent(t.db, storage, keyring, a.userId, a.id);
    expect(await getSentRecord(t.db, other.userId, a.id, keyring)).toEqual({ state: "none" });
    const queued = await seedApplication(t.db);
    expect(await recordSent(t.db, storage, keyring, queued.user.id, queued.app.id)).toBe(false);
  });

  it("is made by the sweep for a submitted one, once, and stays deleted", async () => {
    const a = await submitted();
    await sweepSentRecords(t.db, storage, keyring);
    const view = await getSentRecord(t.db, a.userId, a.id, keyring);
    expect(view.state).toBe("kept");
    const [row] = await t.db.select().from(sentRecords).where(eq(sentRecords.applicationId, a.id));
    expect(await deleteSentRecord(t.db, storage, "00000000-0000-0000-0000-000000000000", a.id)).toBe(false);
    expect(await deleteSentRecord(t.db, storage, a.userId, a.id)).toBe(true);
    expect(await storage.get(row!.resumeKey!)).toBeNull();
    await sweepSentRecords(t.db, storage, keyring);
    expect(await getSentRecord(t.db, a.userId, a.id, keyring)).toEqual({ state: "deleted" });
  });

  it("says nothing was kept for an old one with no report, and keeps no answers without a key", async () => {
    const old = await submitted(false);
    await sweepSentRecords(t.db, storage, keyring);
    expect(await getSentRecord(t.db, old.userId, old.id, keyring)).toEqual({ state: "none" });
    const later = await submitted();
    // The report is encrypted and cannot be read here: left for a sweep that has the key.
    expect(await recordSent(t.db, storage, null, later.userId, later.id)).toBe(false);
    const a = await submitted(true, null);
    await recordSent(t.db, storage, null, a.userId, a.id);
    const view = await getSentRecord(t.db, a.userId, a.id, null);
    expect(view.state === "kept" && view.answers).toBeNull();
  });

  it("moves to a new key on rotation", async () => {
    const a = await submitted();
    await recordSent(t.db, storage, keyring, a.userId, a.id);
    const next = loadEeoKeyring({ EEO_ENCRYPTION_KEY: "b".repeat(64), EEO_ENCRYPTION_KEY_PREVIOUS: "a".repeat(64) })!;
    const report = await reencryptSentRecords(t.db, next);
    expect(report.failed).toBe(0);
    const only = loadEeoKeyring({ EEO_ENCRYPTION_KEY: "b".repeat(64) })!;
    const view = await getSentRecord(t.db, a.userId, a.id, only);
    expect(view.state === "kept" && view.answers?.answers.length).toBeGreaterThan(0);
  });
});
