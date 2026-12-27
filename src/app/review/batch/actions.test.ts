import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { getBatch } from "@/db/batch-review";
import { applications } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { discardBatchAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, cancel: vi.fn() }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/queue-server", () => ({ getRedis: () => ({}) }));
vi.mock("@/db/run-cancel", () => ({ requestRunCancel: state.cancel }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => {
  state.cancel.mockReset();
  state.cancel.mockResolvedValue(true);
});

async function seed(kind: "waiting" | "prepared") {
  const s = await seedApplication(t.db);
  const patch =
    kind === "prepared"
      ? { status: "FAILED" as const, failureCode: "PREPARED" as const, failureReason: "Prepared", failedAt: new Date() }
      : { status: "AWAITING_HUMAN" as const, humanActionReason: "FINAL_REVIEW" as const, awaitingHumanSince: new Date(), startedAt: new Date() };
  await t.db.update(applications).set(patch).where(eq(applications.id, s.app.id));
  return { userId: s.user.id, id: s.app.id };
}
const row = async (id: string) => (await t.db.select().from(applications).where(eq(applications.id, id)))[0];

describe("batch review", () => {
  it("lists only the signed-in user's cards", async () => {
    const mine = await seed("waiting");
    await seed("prepared");
    const batch = await getBatch(t.db, mine.userId, null);
    expect(batch.cards.map((c) => c.id)).toEqual([mine.id]);
    expect(batch.total).toBe(1);
  });

  it("will not discard another user's application", async () => {
    const theirs = [await seed("waiting"), await seed("prepared")];
    state.userId = (await seed("waiting")).userId;
    for (const other of theirs) expect(await discardBatchAction(other.id)).toEqual({ ok: false });
    expect(state.cancel).not.toHaveBeenCalled();
    expect(await row(theirs[1]!.id)).toMatchObject({ failureCode: "PREPARED" });
  });

  it("cancels a waiting run and discards a prepared one for the owner", async () => {
    const waiting = await seed("waiting");
    state.userId = waiting.userId;
    expect(await discardBatchAction(waiting.id)).toEqual({ ok: true });
    expect(state.cancel).toHaveBeenCalledWith(t.db, expect.anything(), waiting.userId, waiting.id);

    const parked = await seed("prepared");
    state.userId = parked.userId;
    expect(await discardBatchAction(parked.id)).toEqual({ ok: true });
    expect(await row(parked.id)).toMatchObject({ failureCode: "CANCELLED" });
  });
});
