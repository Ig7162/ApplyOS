import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as schema from "@/db/schema";
import { renderResumePdf } from "@/lib/resume-pdf";
import { LocalDiskStorage, newResumeKey } from "@/lib/storage";
import { createTestDb, seedApplication } from "@/test/pglite";
import { checkKeywordsAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, storage: undefined as unknown }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({
  verifySession: async () => {
    if (!state.userId) throw new Error("redirect:/login");
    return { userId: state.userId };
  },
}));
vi.mock("@/lib/storage-server", () => ({ getStorage: () => state.storage }));

let t: Awaited<ReturnType<typeof createTestDb>>;
let dir: string;
let storage: LocalDiskStorage;
beforeAll(async () => {
  t = await createTestDb();
  dir = await mkdtemp(path.join(tmpdir(), "ats-action-"));
  storage = new LocalDiskStorage(dir);
  state.db = t.db;
  state.storage = storage;
});
afterAll(async () => {
  await t.close();
  await rm(dir, { recursive: true, force: true });
});

async function seed() {
  const s = await seedApplication(t.db);
  const key = newResumeKey(s.user.id, "pdf");
  const content = { education: [], experience: [], projects: [], skills: [{ name: "Languages", keywords: ["TypeScript"] }] };
  await storage.put(key, (await renderResumePdf(content as never, { fullName: "Jordan Avery", email: "jordan@example.com", location: { country: "US" }, links: [] } as never)).bytes);
  await t.db.update(schema.candidateProfiles).set({ baseResumeKey: key }).where(eq(schema.candidateProfiles.id, s.profile.id));
  await t.db.insert(schema.applicationTailoring).values({ applicationId: s.app.id, userId: s.user.id, postingText: "TypeScript and Kubernetes" });
  return s;
}

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [k, v] of Object.entries(fields)) data.set(k, v);
  return data;
};

describe("checkKeywordsAction", () => {
  it("needs a session", async () => {
    state.userId = "";
    await expect(checkKeywordsAction({}, form({ source: "base", posting: "Python" }))).rejects.toThrow("redirect:/login");
  });

  it("checks the user's own application text, and prefers pasted text", async () => {
    const a = await seed();
    state.userId = a.user.id;
    expect(await checkKeywordsAction({}, form({ source: "base", applicationId: a.app.id }))).toEqual({ result: { found: ["TypeScript"], implied: [], missing: ["Kubernetes"] } });
    expect((await checkKeywordsAction({}, form({ source: "base", applicationId: a.app.id, posting: "Python" }))).result?.missing).toEqual(["Python"]);
  });

  it("never reads another user's posting or resume", async () => {
    const a = await seed();
    const b = await seedApplication(t.db);
    state.userId = b.user.id;
    expect(await checkKeywordsAction({}, form({ source: "base", applicationId: a.app.id }))).toEqual({ error: "Choose an application or paste a job posting." });
    expect(await checkKeywordsAction({}, form({ source: "base", posting: "Python" }))).toEqual({ error: "That resume could not be read." });
  });
});
