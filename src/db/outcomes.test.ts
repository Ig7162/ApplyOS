import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applications, outreachDrafts } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { getAnalytics } from "./analytics";
import { createExpediteDraft, getOfferLeverage, listOutcomes, notifyOfferDeadline, recordOutcome, speedForApplications, undoLastOutcome } from "./outcomes";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const now = new Date("2026-12-24T17:00:00Z");
const done = { status: "SUBMITTED" as const, startedAt: new Date("2026-12-01T12:00:00Z"), submittedAt: new Date("2026-12-01T12:05:00Z") };

async function setup() {
  const offer = await seedApplication(db, { ...done, company: "Offerco" });
  const userId = offer.user.id;
  const add = async (company: string, n: number) => {
    const [row] = await db.insert(applications).values({
      ...done, userId, candidateProfileId: offer.profile.id, company, role: "Engineer",
      jobUrl: `http://fixtures/o/${userId}/${n}`, jobUrlNormalized: `fixtures/o/${userId}/${n}`,
    }).returning();
    return row!;
  };
  return { userId, offer: offer.app, other: await add("Beta", 1), same: await add("Offerco Inc", 2) };
}

describe("outcomes", () => {
  it("is owner-scoped, submitted only, ordered, and undoable", async () => {
    const { userId, offer } = await setup();
    const stranger = await seedApplication(db, done);
    expect(await recordOutcome(db, stranger.user.id, { applicationId: offer.id, stage: "REPLIED" }, now)).toMatchObject({ ok: false });
    expect(await recordOutcome(db, stranger.user.id, { applicationId: offer.id, stage: "nope" }, now)).toMatchObject({ ok: false });
    const queued = await seedApplication(db);
    expect(await recordOutcome(db, queued.user.id, { applicationId: queued.app.id, stage: "REPLIED" }, now)).toMatchObject({ ok: false });

    expect(await recordOutcome(db, userId, { applicationId: offer.id, stage: "INTERVIEW" }, now)).toMatchObject({ ok: true });
    expect(await recordOutcome(db, userId, { applicationId: offer.id, stage: "REPLIED" }, now)).toMatchObject({ ok: false });
    expect(await recordOutcome(db, userId, { applicationId: offer.id, stage: "OFFER", offerDeadline: "2026-12-01" }, now)).toMatchObject({ ok: false });
    expect(await undoLastOutcome(db, stranger.user.id, offer.id)).toBe(false);
    expect((await listOutcomes(db, stranger.user.id)).size).toBe(0);
    expect(await undoLastOutcome(db, userId, offer.id)).toBe(true);
    expect((await listOutcomes(db, userId)).size).toBe(0);
  });

  it("keeps an interview time typed in the user's zone, for interviews only", async () => {
    const { userId, other } = await setup();
    expect(await recordOutcome(db, userId, { applicationId: other.id, stage: "REPLIED", interviewAt: "2027-01-05T14:30" }, now)).toMatchObject({ ok: false });
    expect(await recordOutcome(db, userId, { applicationId: other.id, stage: "INTERVIEW", interviewAt: "2029-01-05T14:30" }, now)).toMatchObject({ ok: false });
    expect(await recordOutcome(db, userId, { applicationId: other.id, stage: "INTERVIEW", interviewAt: "2027-01-05T14:30" }, now)).toMatchObject({ ok: true });
    expect((await listOutcomes(db, userId, [other.id])).get(other.id)?.[0]?.interviewAt?.toISOString()).toBe("2027-01-05T19:30:00.000Z");
  });

  it("feeds speed and analytics from what was recorded", async () => {
    const { userId, other } = await setup();
    await recordOutcome(db, userId, { applicationId: other.id, stage: "INTERVIEW", on: "2026-12-04" }, now);
    expect((await speedForApplications(db, userId, [other.id])).get(other.id)).toMatchObject({ speed: "fast", basis: "your history" });
    expect((await getAnalytics(db, userId)).outcomes).toEqual({ replied: 1, interviews: 1, offers: 0, rejected: 0 });
  });

  it("drafts speed-up notes that need approval and never name the offer company, and pushes once", async () => {
    const { userId, offer, other, same } = await setup();
    const draft = { applicationId: other.id, channel: "EMAIL", recruiterName: "Sam", recruiterEmail: "sam@beta.example" };
    expect(await createExpediteDraft(db, userId, draft, now)).toMatchObject({ ok: false });
    await recordOutcome(db, userId, { applicationId: offer.id, stage: "OFFER", offerDeadline: "2026-12-29" }, now);

    const leverage = await getOfferLeverage(db, userId, now);
    expect(leverage.candidates.map((c) => c.applicationId)).toEqual([other.id]);
    expect(await createExpediteDraft(db, userId, { ...draft, applicationId: same.id }, now)).toMatchObject({ ok: false });
    expect(await createExpediteDraft(db, userId, draft, now)).toEqual({ ok: true });
    const [saved] = await db.select().from(outreachDrafts).where(eq(outreachDrafts.userId, userId));
    expect(saved).toMatchObject({ status: "DRAFT", approvedAt: null, applicationId: other.id });
    expect(`${saved!.subject} ${saved!.generatedMessage}`).not.toMatch(/offerco/i);

    const blocked = vi.fn(async () => ({ sent: 0 }));
    expect(await notifyOfferDeadline(db, userId, offer.id, blocked, now)).toBe(false);
    const send = vi.fn(async () => ({ sent: 1 }));
    expect(await notifyOfferDeadline(db, userId, offer.id, send, now)).toBe(true);
    expect(await notifyOfferDeadline(db, userId, offer.id, send, now)).toBe(false);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith(userId, expect.objectContaining({ body: "Offer deadline in 5 days — 1 application you could nudge" }));
  });
});
