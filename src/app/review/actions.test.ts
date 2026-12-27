import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applications } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { discardPreparedAction, openPreparedAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, enqueue: vi.fn(), redirect: vi.fn() }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/queue-server", () => ({ getRunQueue: () => ({}) }));
vi.mock("@/queue/enqueue", () => ({ enqueueApplicationRun: state.enqueue }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: state.redirect }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => {
  state.enqueue.mockReset();
  state.redirect.mockReset();
});

async function parked() {
  const s = await seedApplication(t.db);
  await t.db.update(applications).set({ status: "FAILED", failureCode: "PREPARED", failureReason: "Prepared", failedAt: new Date() }).where(eq(applications.id, s.app.id));
  return { userId: s.user.id, id: s.app.id };
}
const form = (id: string) => {
  const f = new FormData();
  f.set("id", id);
  return f;
};
const code = async (id: string) => (await t.db.select().from(applications).where(eq(applications.id, id)))[0];

describe("prepared application actions", () => {
  it("do nothing to another user's application", async () => {
    const mine = await parked();
    state.userId = (await parked()).userId;
    await openPreparedAction(form(mine.id));
    await discardPreparedAction(form(mine.id));
    expect(await code(mine.id)).toMatchObject({ status: "FAILED", failureCode: "PREPARED", attemptCount: 0 });
    expect(state.enqueue).not.toHaveBeenCalled();
    expect(state.redirect).not.toHaveBeenCalled();
  });

  it("open enqueues the new attempt and goes to the live page", async () => {
    const mine = await parked();
    state.userId = mine.userId;
    await openPreparedAction(form(mine.id));
    expect(state.enqueue).toHaveBeenCalledWith(expect.anything(), t.db, mine.id, 1);
    expect(state.redirect).toHaveBeenCalledWith(`/applications/${mine.id}/live`);
  });

  it("discard cancels the owner's application", async () => {
    const mine = await parked();
    state.userId = mine.userId;
    await discardPreparedAction(form(mine.id));
    expect(await code(mine.id)).toMatchObject({ failureCode: "CANCELLED" });
  });
});
