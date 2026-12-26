import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { listLearnedAnswers } from "@/db/learned-answers";
import { loadPrepared, savePrepared } from "@/db/prepared";
import { saveRunReport } from "@/db/run-reports";
import { applications, candidateProfiles } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { parseEeoKey } from "@/lib/eeo-crypto";
import { createTestDb, seedApplication } from "@/test/pglite";
import { pushHandoffGroup } from "@/worker/processors/handoff-group-push";
import { answerHandoffGroupAction } from "./group-actions";

const keyring = { current: parseEeoKey("d".repeat(64)), previous: [] };
const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, busy: "", broken: "", sent: [] as { id: string }[] }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/report-keyring", () => ({ reportKeyring: () => keyring }));
vi.mock("@/lib/queue-server", () => ({
  getRedis: () => ({ get: async (key: string) => (state.busy && key.includes(state.busy) ? String(Date.now()) : null) }),
}));
vi.mock("@/queue/enqueue", () => ({
  sendRunSignal: async (_r: unknown, id: string, s: object) => {
    if (id === state.broken) throw new Error("redis down");
    state.sent.push({ ...s, id });
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => {
  state.sent = [];
  state.busy = "";
  state.broken = "";
});

const KEY = "preferred team|choice";
let n = 0;

/** A user with one application per status, all stopped on the same question. */
async function seed(...statuses: ("waiting" | "prepared")[]) {
  const first = await seedApplication(t.db);
  const userId = first.user.id;
  const [profile] = await t.db.select().from(candidateProfiles).where(eq(candidateProfiles.userId, userId));
  const ids: string[] = [];
  for (const [i, status] of statuses.entries()) {
    let id = first.app.id;
    if (i > 0) {
      n += 1;
      const url = `http://fixtures/group/${n}`;
      [{ id }] = await t.db
        .insert(applications)
        .values({ userId, candidateProfileId: profile!.id, jobUrl: url, jobUrlNormalized: url, company: `Co${i}`, role: "Engineer" })
        .returning({ id: applications.id });
    }
    const set = status === "prepared"
      ? { status: "FAILED" as const, failureCode: "PREPARED", failureReason: "Prepared", failedAt: new Date() }
      : { status: "AWAITING_HUMAN" as const, humanActionReason: "UNKNOWN_FIELD" as const, startedAt: new Date(), awaitingHumanSince: new Date() };
    await t.db.update(applications).set(set).where(eq(applications.id, id));
    const entry = reportEntry({ label: "Preferred team", kind: "select", required: true, outcome: "NEEDS_YOU", source: "none", options: ["Infra", "Web"] });
    await saveRunReport(t.db, { userId, applicationId: id, attempt: first.app.attemptCount, entries: [entry] }, keyring);
    if (status === "prepared") {
      await savePrepared(t.db, { userId, applicationId: id, attempt: 0, answers: [], needs: ["Preferred team"], notes: [], reason: "UNKNOWN_FIELD", humanTouched: false, tailoredResumeId: null }, keyring);
    }
    ids.push(id);
  }
  state.userId = userId;
  return { userId, ids };
}

describe("answerHandoffGroupAction", () => {
  it("fills waiting runs, saves prepared ones and learns the answer", async () => {
    const s = await seed("waiting", "prepared");
    const result = await answerHandoffGroupAction(KEY, ["web"], s.ids);
    expect(result.ok && result.results.map((r) => r.status).sort()).toEqual(["saved", "sent"]);
    expect(state.sent).toMatchObject([{ id: s.ids[0], kind: "FILL_FIELD", values: ["Web"], userId: s.userId }]);
    expect((await loadPrepared(t.db, s.userId, s.ids[1]!, keyring))?.answers).toMatchObject([{ values: ["Web"] }]);
    expect((await listLearnedAnswers(t.db, s.userId)).map((a) => a.values)).toEqual([["Web"]]);
  });

  it("reports each failure and still does the rest", async () => {
    const s = await seed("waiting", "waiting", "waiting");
    state.busy = s.ids[0]!;
    state.broken = s.ids[1]!;
    const result = await answerHandoffGroupAction(KEY, ["Web"], s.ids);
    expect(result.ok && Object.fromEntries(result.results.map((r) => [r.applicationId, r.status]))).toEqual({
      [s.ids[0]!]: "failed", [s.ids[1]!]: "failed", [s.ids[2]!]: "sent",
    });
  });

  it("takes the group, its options and its owner from the server", async () => {
    const other = await seed("waiting", "waiting");
    const s = await seed("waiting", "waiting");
    expect((await answerHandoffGroupAction(KEY, ["Data"], s.ids)).ok).toBe(false);
    expect((await answerHandoffGroupAction("salary|text", ["1"], s.ids)).ok).toBe(false);
    expect((await answerHandoffGroupAction(KEY, ["Web"], other.ids)).ok).toBe(false);
    expect(state.sent).toEqual([]);
    await answerHandoffGroupAction(KEY, ["Web"], [s.ids[0]!, other.ids[0]!]);
    expect(state.sent.map((x) => x.id)).toEqual([s.ids[0]]);
  });
});

describe("pushHandoffGroup", () => {
  const store = () => {
    const keys = new Map<string, string>();
    return {
      set: async (k: string, v: string) => (keys.has(k) ? null : (keys.set(k, v), "OK")),
      get: async (k: string) => keys.get(k) ?? null,
      del: async (k: string) => keys.delete(k),
    };
  };

  it("sends counts for a group of three, once an hour, and not for two", async () => {
    const push = vi.fn(async () => ({ sent: 1, removed: 0, failed: 0 }));
    const redis = store();
    const two = await seed("waiting", "prepared");
    await pushHandoffGroup({ db: t.db, redis, push, keyring, userId: two.userId, applicationId: two.ids[0]! });
    expect(push).not.toHaveBeenCalled();
    const s = await seed("waiting", "waiting", "prepared");
    const send = () => pushHandoffGroup({ db: t.db, redis, push, keyring, userId: s.userId, applicationId: s.ids[0]! });
    await send();
    await send();
    expect(push.mock.calls).toEqual([[s.userId, { title: "ApplyOS", body: "One answer clears 3 applications", url: "/review" }]]);
  });

  it("releases the hour when nothing went out", async () => {
    const push = vi.fn(async () => ({ sent: 0, removed: 0, failed: 0 }));
    const redis = store();
    const s = await seed("waiting", "waiting", "waiting");
    for (let i = 0; i < 2; i += 1) await pushHandoffGroup({ db: t.db, redis, push, keyring, userId: s.userId, applicationId: s.ids[0]! });
    expect(push).toHaveBeenCalledTimes(2);
  });
});
