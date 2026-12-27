import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  listSubscriptions,
  MAX_SUBSCRIPTIONS_PER_USER,
  removeSubscription,
  saveSubscription,
  setPushEnabled,
  SubscriptionTakenError,
} from "@/db/push-subscriptions";
import { pushSubscriptions, users } from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/pglite";
import { createPushSender, type PushTransport } from "./push";
import { loadPushEnv } from "./push-env";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());
beforeEach(async () => void (await db.delete(pushSubscriptions)));

let n = 0;
async function newUser() {
  const [u] = await db.insert(users).values({ email: `push${(n += 1)}@example.com` }).returning();
  return u.id;
}
const sub = (name: string, auth = "a".repeat(22)) => ({ endpoint: `https://web.push.apple.com/${name}`, keys: { p256dh: "B".repeat(87), auth } });
const vapid = { publicKey: "p", privateKey: "k", subject: "mailto:a@example.com" };
const message = { title: "Acme needs you", body: "Engineer", url: "/review" };
const log = { warn: vi.fn() };
const fail = (statusCode: number) => Object.assign(new Error("refused https://web.push.apple.com/secret"), { statusCode });

describe("subscriptions are owner-scoped", () => {
  it("stores a short device label and only removes the caller's own", async () => {
    const [a, b] = [await newUser(), await newUser()];
    await saveSubscription(db, a, sub("a"), "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)");
    await removeSubscription(db, b, sub("a").endpoint);
    expect(await listSubscriptions(db, a)).toHaveLength(1);
    expect(await listSubscriptions(db, b)).toHaveLength(0);
    const [row] = await db.select().from(pushSubscriptions);
    expect(row.userAgent).toBe("iPhone");
    await removeSubscription(db, a, sub("a").endpoint);
    expect(await listSubscriptions(db, a)).toHaveLength(0);
  });

  it("moves an endpoint to another account only with the same keys", async () => {
    const [a, b] = [await newUser(), await newUser()];
    await saveSubscription(db, a, sub("shared"), null);
    await expect(saveSubscription(db, b, sub("shared", "z".repeat(22)), null)).rejects.toThrow(SubscriptionTakenError);
    expect(await listSubscriptions(db, a)).toHaveLength(1);
    await saveSubscription(db, b, sub("shared"), null);
    expect(await listSubscriptions(db, a)).toHaveLength(0);
    expect(await listSubscriptions(db, b)).toHaveLength(1);
  });

  it("rejects an unknown push host and caps devices per user", async () => {
    const a = await newUser();
    await expect(saveSubscription(db, a, { ...sub("x"), endpoint: "https://internal.example/x" }, null)).rejects.toThrow();
    for (let i = 0; i < MAX_SUBSCRIPTIONS_PER_USER + 2; i += 1) await saveSubscription(db, a, sub(`d${i}`), null);
    expect(await listSubscriptions(db, a)).toHaveLength(MAX_SUBSCRIPTIONS_PER_USER);
  });
});

describe("sending", () => {
  it("sends only title, body and url to the owner's devices", async () => {
    const [a, b] = [await newUser(), await newUser()];
    await saveSubscription(db, a, sub("a"), null);
    await saveSubscription(db, b, sub("b"), null);
    const transport = vi.fn<PushTransport>(async () => {});
    const send = createPushSender({ db, vapid, log, transport });
    expect(await send(a, { ...message, email: "me@example.com" } as typeof message)).toMatchObject({ sent: 1 });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(transport.mock.calls[0]?.[0].endpoint).toBe(sub("a").endpoint);
    expect(JSON.parse(transport.mock.calls[0]?.[1] ?? "")).toEqual(message);
    const [row] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.userId, a));
    expect(row.lastSuccessAt).not.toBeNull();
  });

  it.each([404, 410])("deletes a subscription on %i", async (status) => {
    const a = await newUser();
    await saveSubscription(db, a, sub("gone"), null);
    const send = createPushSender({ db, vapid, log, transport: async () => Promise.reject(fail(status)) });
    expect(await send(a, message)).toMatchObject({ removed: 1, sent: 0 });
    expect(await listSubscriptions(db, a)).toHaveLength(0);
  });

  it("keeps it on other failures, counts them, never throws and never logs the endpoint", async () => {
    const a = await newUser();
    await saveSubscription(db, a, sub("flaky"), null);
    log.warn.mockClear();
    const send = createPushSender({ db, vapid, log, transport: async () => Promise.reject(fail(500)) });
    expect(await send(a, message)).toMatchObject({ failed: 1 });
    const [row] = await db.select().from(pushSubscriptions);
    expect(row.failureCount).toBe(1);
    expect(JSON.stringify(log.warn.mock.calls)).not.toContain("web.push");
  });

  it("sends nothing when the user switched push off or the server has no keys", async () => {
    const a = await newUser();
    await saveSubscription(db, a, sub("off"), null);
    await setPushEnabled(db, a, false);
    const transport = vi.fn<PushTransport>(async () => {});
    expect(await createPushSender({ db, vapid, log, transport })(a, message)).toMatchObject({ skipped: "disabled" });
    expect(await createPushSender({ db, vapid: null, log, transport })(a, message)).toMatchObject({ skipped: "not_configured" });
    expect(transport).not.toHaveBeenCalled();
    // Subscribing again switches it back on.
    await saveSubscription(db, a, sub("off"), null);
    expect(await createPushSender({ db, vapid, log, transport })(a, message)).toMatchObject({ sent: 1 });
  });
});

describe("loadPushEnv", () => {
  const good = { VAPID_PUBLIC_KEY: "B".repeat(87), VAPID_PRIVATE_KEY: "k".repeat(43), VAPID_SUBJECT: "mailto:me@example.com" };
  it("is off without keys, and says which variable is wrong without its value", () => {
    expect(loadPushEnv({})).toEqual({ vapid: null, problem: null });
    expect(loadPushEnv({ VAPID_PUBLIC_KEY: "", VAPID_PRIVATE_KEY: "" })).toEqual({ vapid: null, problem: null });
    expect(loadPushEnv({ ...good, VAPID_SUBJECT: "me@example.com" })).toEqual({ vapid: null, problem: "Missing or malformed: VAPID_SUBJECT" });
    expect(loadPushEnv(good).vapid?.subject).toBe(good.VAPID_SUBJECT);
  });
});
