import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getLatestTailored, insertDraft, setTailoringState } from "@/db/tailored-resumes";
import { stageValue } from "@/domain/tailored-card-state";
import { saveProposal } from "@/lib/rewrite-proposals";
import { newResumeKey } from "@/lib/storage";
import type { TailorStatus } from "@/lib/tailor-status";
import { createTestDb, seedApplication } from "@/test/pglite";
import { GET } from "./route";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, redis: new Map<string, string>(), reads: 0 }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
const redis = {
  get: async (k: string) => ((state.reads += 1), state.redis.get(k) ?? null),
  set: async (k: string, v: string) => void state.redis.set(k, v),
  del: async (k: string) => void state.redis.delete(k),
};
vi.mock("@/lib/queue-server", () => ({ getRedis: () => redis }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(async () => {
  await t.close();
});

const get = (applicationId: string, at: string[] = []) => {
  const q = new URLSearchParams({ applicationId });
  for (const a of at) q.append("at", a);
  return GET(new Request(`http://test/api/tailored-resumes/status?${q}`));
};

async function seed() {
  const s = await seedApplication(t.db);
  const userId = s.user.id;
  await insertDraft(t.db, {
    userId,
    applicationId: s.app.id,
    content: { experience: [], projects: [], skills: [], education: [] },
    lint: { issues: [], keywords: { used: [], unused: [], missing: [] }, wordCount: 0 },
    fileKey: newResumeKey(userId, "pdf"),
  });
  const row = (await getLatestTailored(t.db, userId, s.app.id))!;
  await setTailoringState(t.db, userId, s.app.id, { generation: stageValue("WRITING", 1000), postingText: "secret posting" });
  await saveProposal(redis, row.id, "w0:0", { status: "READY", at: Date.now(), text: "Suggested bullet" });
  return { userId, applicationId: s.app.id, rowId: row.id };
}

describe("tailoring status", () => {
  it("gives the owner the stage and the suggestion asked for", async () => {
    const s = await seed();
    state.userId = s.userId;
    const res = await get(s.applicationId, ["w0:0"]);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const body = (await res.json()) as TailorStatus;
    expect(body).toMatchObject({ rowId: s.rowId, generation: { kind: "working", stage: "WRITING", startedMs: 1000 }, proposals: { "w0:0": { text: "Suggested bullet" } } });
    expect(JSON.stringify(body)).not.toContain("secret posting");
  });

  it("is not found for anyone else, before anything about it is read", async () => {
    const s = await seed();
    state.userId = (await seed()).userId;
    state.reads = 0;
    const res = await get(s.applicationId, ["w0:0"]);
    expect(res.status).toBe(404);
    expect(state.reads).toBe(0);
  });

  it("rejects malformed input", async () => {
    state.userId = (await seed()).userId;
    expect((await get("nope")).status).toBe(400);
  });
});
