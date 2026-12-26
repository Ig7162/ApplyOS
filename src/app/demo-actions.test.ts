import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getDemoSettings, loadDemo, loadDemoIdentity } from "@/db/demo-mode";
import { candidateProfiles } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { setDemoModeAction } from "./demo-actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({
  verifySession: async () => {
    if (!state.userId) throw new Error("redirect /login");
    return { userId: state.userId };
  },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());

const off = { on: false, hideSchool: false, hideEmployers: false };

describe("demo mode toggle", () => {
  it("is off by default and changes only the signed-in user's switch", async () => {
    const mine = (await seedApplication(t.db)).user.id;
    const theirs = (await seedApplication(t.db)).user.id;
    expect(await getDemoSettings(t.db, mine)).toEqual(off);
    state.userId = mine;
    expect(await setDemoModeAction({ on: true })).toEqual({ ok: true });
    expect(await setDemoModeAction({ hideSchool: true })).toEqual({ ok: true });
    expect(await getDemoSettings(t.db, mine)).toEqual({ on: true, hideSchool: true, hideEmployers: false });
    expect(await getDemoSettings(t.db, theirs)).toEqual(off);
  });

  it("refuses a user id from the browser and a signed-out caller", async () => {
    const mine = (await seedApplication(t.db)).user.id;
    const theirs = (await seedApplication(t.db)).user.id;
    state.userId = mine;
    expect(await setDemoModeAction({ on: true, userId: theirs })).toEqual({ ok: false });
    expect(await getDemoSettings(t.db, theirs)).toEqual(off);
    state.userId = "";
    await expect(setDemoModeAction({ on: true })).rejects.toThrow("redirect");
  });

  it("masks on the way out without changing what is stored, using only the owner's values", async () => {
    const mine = await seedApplication(t.db);
    const other = await seedApplication(t.db);
    const resumeData = { ...(mine.profile.resumeData as object), basics: { fullName: "Jordan Harper", email: "jh@gmail.com", location: { city: "Boone", country: "US" }, links: [] } };
    await t.db.update(candidateProfiles).set({ resumeData: resumeData as never }).where(eq(candidateProfiles.id, mine.profile.id));
    expect((await loadDemo(t.db, mine.user.id)).mask("Jordan")).toBe("Jordan");
    state.userId = mine.user.id;
    await setDemoModeAction({ on: true });
    expect((await loadDemo(t.db, mine.user.id)).mask("Jordan Harper, Boone")).toBe("Alex Rivera, Raleigh");
    expect((await loadDemoIdentity(t.db, other.user.id)).names).toEqual(["T"]);
    const [stored] = await t.db.select().from(candidateProfiles).where(eq(candidateProfiles.id, mine.profile.id));
    expect(stored!.resumeData).toEqual(resumeData);
  });
});
