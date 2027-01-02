import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pushSubscriptions } from "@/db/schema";
import { testMessage } from "@/domain/push-messages";
import { createPushSender } from "@/lib/push";
import { createTestDb, seedApplication } from "@/test/pglite";
import { hasClaimableQueued } from "./claimable";
import { getVacation, listVacationers, setVacation } from "./vacation";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

const now = new Date("2027-01-05T12:00:00Z");

describe("vacation", () => {
  it("is per user, ends by itself, and pauses claiming and notifications", async () => {
    const me = await seedApplication(t.db);
    const other = await seedApplication(t.db);
    expect(await getVacation(t.db, me.user.id, now)).toEqual({ on: false, until: null });
    expect(await hasClaimableQueued(t.db, other.app.id, now)).toBe(true);

    expect(await setVacation(t.db, me.user.id, { on: true, until: "2027-01-04" }, now)).toMatchObject({ ok: false });
    expect(await setVacation(t.db, me.user.id, { on: true, until: "2027-01-08" }, now)).toEqual({ ok: true });
    expect([...(await listVacationers(t.db, now))]).toEqual([me.user.id]);
    expect(await hasClaimableQueued(t.db, other.app.id, now)).toBe(false);
    expect((await getVacation(t.db, me.user.id, new Date("2027-01-10T12:00:00Z"))).on).toBe(false);

    await t.db.insert(pushSubscriptions).values({ userId: me.user.id, endpoint: "https://web.push.apple.com/x", p256dh: "k", auth: "a" });
    const transport = vi.fn(async () => undefined);
    const send = createPushSender({ db: t.db, vapid: { subject: "mailto:a@example.com", publicKey: "p", privateKey: "s" }, log: { warn: () => {} }, transport, now: () => now });
    expect(await send(me.user.id, { title: "x", body: "y", url: "/review", urgent: true })).toMatchObject({ skipped: "disabled" });
    expect(await send(me.user.id, testMessage())).toMatchObject({ sent: 1 });

    expect(await setVacation(t.db, me.user.id, { on: false, until: null }, now)).toEqual({ ok: true });
    expect((await listVacationers(t.db, now)).size).toBe(0);
  });
});
