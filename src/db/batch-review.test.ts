import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BATCH_LIMIT, getBatch } from "@/db/batch-review";
import { saveProof } from "@/db/form-proofs";
import { applications, preparedApplications } from "@/db/schema";
import { createTestDb, seedApplication } from "@/test/pglite";
import { fakeProofResult } from "@/test/proof";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

type Owner = Awaited<ReturnType<typeof seedApplication>>;
let n = 0;
/** Just after the forms below were saved, so none of them is archived yet. */
const NOW = new Date(Date.UTC(2026, 10, 14));

/** One more filled form of this user's, saved or open; `ready` = with a full check. */
async function form(owner: Owner, kind: "waiting" | "prepared", ready: boolean, day: number) {
  n += 1;
  const at = new Date(Date.UTC(2026, 10, day, 12, n % 60));
  const state =
    kind === "prepared"
      ? { status: "FAILED" as const, failureCode: "PREPARED" as const, failureReason: "Prepared", failedAt: at }
      : { status: "AWAITING_HUMAN" as const, humanActionReason: "FINAL_REVIEW" as const, awaitingHumanSince: at, startedAt: at };
  const [app] = await t.db
    .insert(applications)
    .values({ userId: owner.user.id, candidateProfileId: owner.profile.id, jobUrl: `http://fixtures/ready/${n}`, jobUrlNormalized: `fixtures/ready/${n}`, company: "Acme", role: "Engineer", ...state })
    .returning();
  if (kind === "prepared") await t.db.insert(preparedApplications).values({ applicationId: app!.id, userId: owner.user.id, reason: "FINAL_REVIEW", attempt: 0, needs: [], notes: [], humanTouched: false, autoEligible: false });
  if (ready) await saveProof(t.db, { userId: owner.user.id, applicationId: app!.id, attempt: 0, result: fakeProofResult() });
  return app!.id;
}

/** A user whose own seeded application is out of the way. */
async function owner() {
  const s = await seedApplication(t.db);
  await t.db.delete(applications).where(eq(applications.id, s.app.id));
  return s;
}

describe("batch review of ready forms only", () => {
  it("shows just the forms where only Submit is left, and counts those", async () => {
    const me = await owner();
    const open = await form(me, "waiting", true, 3);
    await form(me, "waiting", false, 1);
    const saved = await form(me, "prepared", true, 2);
    await form(me, "prepared", false, 1);
    const batch = await getBatch(t.db, me.user.id, null, NOW, "oldest", { readyOnly: true });
    expect(batch.cards.map((c) => c.id)).toEqual([saved, open]);
    expect(batch.total).toBe(2);
    expect((await getBatch(t.db, me.user.id, null, NOW, "oldest")).total).toBe(4);
  });

  it("filters before it limits, so a ready form behind many others is not cut off", async () => {
    const me = await owner();
    for (let i = 0; i < BATCH_LIMIT; i++) await form(me, "prepared", false, 1);
    const last = await form(me, "prepared", true, 12);
    const batch = await getBatch(t.db, me.user.id, null, NOW, "oldest", { readyOnly: true });
    expect(batch.cards.map((c) => c.id)).toEqual([last]);
    expect(batch.total).toBe(1);
  });

  it("is empty when nothing is ready", async () => {
    const me = await owner();
    await form(me, "prepared", false, 1);
    expect(await getBatch(t.db, me.user.id, null, NOW, undefined, { readyOnly: true })).toMatchObject({ cards: [], total: 0 });
  });
});
