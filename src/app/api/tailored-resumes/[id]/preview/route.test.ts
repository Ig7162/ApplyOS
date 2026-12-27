import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveDemoSettings } from "@/db/demo-mode";
import { tailoredResumes } from "@/db/schema";
import { getLatestTailored, insertDraft } from "@/db/tailored-resumes";
import { extractPdf } from "@/lib/ats-extract";
import { LocalDiskStorage, newResumeKey } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import { GET } from "./route";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, storage: undefined as unknown }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/storage-server", () => ({ getStorage: () => state.storage }));

let t: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
let storage: LocalDiskStorage;
beforeAll(async () => {
  t = await createTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "preview-"));
  storage = new LocalDiskStorage(dir);
  state.db = t.db;
  state.storage = storage;
});
afterAll(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});

const get = (id: string) => GET(new Request("http://test/preview"), { params: Promise.resolve({ id }) });

async function seedDraft() {
  const s = await seedApplication(t.db);
  const userId = s.user.id;
  await insertDraft(t.db, {
    userId,
    applicationId: s.app.id,
    content: { experience: [], projects: [], skills: [{ name: "Languages", keywords: ["TypeScript"] }], education: [] },
    lint: { issues: [], keywords: { used: [], unused: [], missing: [] }, wordCount: 1 },
    fileKey: newResumeKey(userId, "pdf"),
  });
  const row = await getLatestTailored(t.db, userId, s.app.id);
  if (!row) throw new Error("no draft");
  return { userId, row };
}

describe("tailored resume preview route", () => {
  it("renders the owner's draft inline without storing anything", async () => {
    const { userId, row } = await seedDraft();
    state.userId = userId;
    const res = await get(row.id);
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/pdf");
    expect(res.headers.get("Content-Disposition")).toBe('inline; filename="resume-preview.pdf"');
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect((await PDFDocument.load(await res.arrayBuffer())).getPageCount()).toBe(1);
    expect(await readdir(dir)).toEqual([]);
  });

  it("returns the stored file for an approved version", async () => {
    const { userId, row } = await seedDraft();
    const stored = Buffer.from("%PDF-stored");
    await storage.put(row.fileKey, stored);
    await t.db.update(tailoredResumes).set({ status: "APPROVED" }).where(eq(tailoredResumes.id, row.id));
    state.userId = userId;
    expect(Buffer.from(await (await get(row.id)).arrayBuffer())).toEqual(stored);
  });

  it("renders the demo identity, never the stored file, in demo mode", async () => {
    const { userId, row } = await seedDraft();
    await storage.put(row.fileKey, Buffer.from("%PDF-stored"));
    await t.db.update(tailoredResumes).set({ status: "APPROVED" }).where(eq(tailoredResumes.id, row.id));
    await saveDemoSettings(t.db, userId, { on: true });
    state.userId = userId;
    const res = await get(row.id);
    const pdf = await extractPdf(new Uint8Array(await res.arrayBuffer()));
    const text = pdf.pages.flatMap((p) => p.items.map((i) => i.text)).join(" ");
    expect(text).toContain("Alex Rivera");
    expect(text).toContain("alex@example.com");
    expect(text).not.toMatch(/u\d+-\d+@/);
    expect(Buffer.from((await storage.get(row.fileKey))!)).toEqual(Buffer.from("%PDF-stored"));
  });

  it("gives another user the same 404 as a missing id", async () => {
    const { row } = await seedDraft();
    state.userId = (await seedApplication(t.db)).user.id;
    const theirs = await get(row.id);
    const missing = await get("00000000-0000-4000-8000-000000000000");
    expect([theirs.status, missing.status]).toEqual([404, 404]);
    expect(await theirs.text()).toBe(await missing.text());
  });

  it("rejects a malformed id", async () => {
    expect((await get("nope")).status).toBe(400);
  });
});
