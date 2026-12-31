import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveDemoSettings } from "@/db/demo-mode";
import { saveRunReport } from "@/db/run-reports";
import { reportEntry } from "@/domain/fill-report";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { newResumeKey, verifyStorageToken } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import { GET } from "./route";

const SECRET = "s".repeat(40);
const keyring = { current: parseEeoKey("c".repeat(64)), previous: [] };
const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, files: new Set<string>() }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ getSession: async () => (state.userId ? { userId: state.userId } : null) }));
vi.mock("@/lib/report-keyring", () => ({ reportKeyring: () => keyring }));
vi.mock("@/lib/storage-server", () => ({ getStorage: () => ({ get: async (key: string) => (state.files.has(key) ? new Uint8Array([1]) : null) }), storageSigningSecret: () => SECRET }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => {
  state.userId = "";
  state.files.clear();
});

const get = (id: string) => GET(new Request("http://app/api"), { params: Promise.resolve({ id }) });

async function seed(owner?: string) {
  const s = await seedApplication(t.db);
  const key = newResumeKey(owner ?? s.user.id, "pdf");
  const entry = reportEntry({ label: "Resume", kind: "file", required: true, outcome: "FILLED", source: "profile", value: "Jane_Doe_Resume.pdf", from: { file: { tailored: true, key, company: "Acme" } } });
  await saveRunReport(t.db, { userId: s.user.id, applicationId: s.app.id, attempt: 0, entries: [entry] }, keyring);
  state.files.add(key);
  return { userId: s.user.id, id: s.app.id, key };
}

describe("GET /api/applications/[id]/resume-file", () => {
  it("sends the owner to a fresh signed link of the file that went up", async () => {
    const s = await seed();
    state.userId = s.userId;
    const r = await get(s.id);
    expect(r.status).toBe(307);
    const token = r.headers.get("location")!.replace("/api/files/", "");
    expect(verifyStorageToken(SECRET, token)).toBe(s.key);
  });

  it("gives nothing to anyone else, signed out, in demo mode, or for a key that is not theirs", async () => {
    const s = await seed();
    expect((await get(s.id)).status).toBe(401);
    state.userId = (await seedApplication(t.db)).user.id;
    expect((await get(s.id)).status).toBe(404);
    expect((await get("not-an-id")).status).toBe(404);
    state.userId = s.userId;
    await saveDemoSettings(t.db, s.userId, { on: true });
    expect((await get(s.id)).status).toBe(404);
    const foreign = await seed("33333333-3333-4333-8333-333333333333");
    state.userId = foreign.userId;
    expect((await get(foreign.id)).status).toBe(404);
  });

  it("says so when the file is gone", async () => {
    const s = await seed();
    state.userId = s.userId;
    state.files.clear();
    const r = await get(s.id);
    expect(r.status).toBe(410);
    expect(await r.text()).toMatch(/replaced or deleted/);
  });
});
