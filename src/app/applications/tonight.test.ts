import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { saveOvernightSettings } from "@/db/overnight";
import { applications } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { queueForTonightAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, enqueue: vi.fn(), remove: vi.fn(async () => undefined) }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/queue-server", () => ({ getRunQueue: () => ({ remove: state.remove }) }));
vi.mock("@/queue/enqueue", () => ({ enqueueApplicationRun: state.enqueue }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());
beforeEach(() => vi.clearAllMocks());

const form = (id: string) => {
  const f = new FormData();
  f.set("id", id);
  return f;
};
const held = async (id: string) => (await t.db.select().from(applications).where(eq(applications.id, id)))[0]!.overnightHold;

describe("queue for tonight", () => {
  it("holds only the owner's application and never enqueues a run", async () => {
    const mine = await seedApplication(t.db);
    const other = await seedApplication(t.db);
    await saveOvernightSettings(t.db, mine.user.id, { enabled: true, start: "23:00", end: "07:00", timeZone: "America/New_York", maxPerNight: 10, source: "queued", fitThreshold: 80, parallel: 2 });
    await saveOvernightSettings(t.db, other.user.id, { enabled: true, start: "23:00", end: "07:00", timeZone: "America/New_York", maxPerNight: 10, source: "queued", fitThreshold: 80, parallel: 2 });

    state.userId = other.user.id;
    await queueForTonightAction(form(mine.app.id));
    expect(await held(mine.app.id)).toBe(false);

    state.userId = mine.user.id;
    await queueForTonightAction(form(mine.app.id));
    expect(await held(mine.app.id)).toBe(true);
    expect(state.enqueue).not.toHaveBeenCalled();
  });
});
