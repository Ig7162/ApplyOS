import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { saveDemoSettings } from "@/db/demo-mode";
import { applications } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { runAnywayAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, woken: [] as string[] }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/queue-server", () => ({ getRunQueue: () => ({}) }));
vi.mock("@/queue/enqueue", () => ({ enqueueOrWakeRun: async (_q: unknown, _db: unknown, id: string) => void state.woken.push(id) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());

const form = (id: string) => {
  const f = new FormData();
  f.set("id", id);
  return f;
};
const flag = async (id: string) => (await t.db.select().from(applications).where(eq(applications.id, id)))[0]!.runAnyway;

describe("Run anyway", () => {
  it("lifts the hold on the owner's queued job and wakes it, never in demo mode", async () => {
    const mine = await seedApplication(t.db);
    const other = await seedApplication(t.db);

    state.userId = other.user.id;
    await runAnywayAction(form(mine.app.id));
    expect([await flag(mine.app.id), state.woken]).toEqual([false, []]);

    state.userId = mine.user.id;
    await saveDemoSettings(t.db, mine.user.id, { on: true, hideSchool: false, hideEmployers: false });
    await runAnywayAction(form(mine.app.id));
    expect(await flag(mine.app.id)).toBe(false);

    await saveDemoSettings(t.db, mine.user.id, { on: false, hideSchool: false, hideEmployers: false });
    await runAnywayAction(form(mine.app.id));
    expect([await flag(mine.app.id), state.woken]).toEqual([true, [mine.app.id]]);
  });
});
