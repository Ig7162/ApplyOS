import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applicationEvents, workdayAccounts } from "@/db/schema";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { getReviewQueue } from "./review-queue";
import { savedAccountsFor } from "./workday-accounts";
import { transitionApplication } from "./application-transitions";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

const HOST = "acme.wd5.myworkdayjobs.com";
const account = (userId: string, tenantHost: string, status: "ACTIVE" | "PENDING_VERIFICATION") =>
  db.insert(workdayAccounts).values({ userId, tenantHost, company: "Acme", email: "a@example.test", status, password: { v: 1, kid: "k", iv: "i", tag: "t", ct: "c" } });

describe("savedAccountsFor", () => {
  it("finds the tenant from the handoff, else from the job link, for this user only", async () => {
    const { user, app } = await seedApplication(db);
    const other = await seedApplication(db);
    await account(user.id, HOST, "PENDING_VERIFICATION");
    await account(other.user.id, "globex.wd1.myworkdayjobs.com", "ACTIVE");
    await db.insert(applicationEvents).values({ applicationId: app.id, toStatus: "AWAITING_HUMAN", actor: "WORKER", metadata: { workdayTenant: HOST } });
    const rows = [
      { id: app.id, jobUrl: "https://careers.example.test/job/1", reason: "WORKDAY_ACCOUNT" as const },
      { id: other.app.id, jobUrl: `https://${HOST}/en-US/x/job/2`, reason: "LOGIN_REQUIRED" as const },
    ];
    expect(await savedAccountsFor(db, user.id, rows)).toEqual(new Map([[app.id, "PENDING_VERIFICATION"], [other.app.id, "PENDING_VERIFICATION"]]));
    // Someone else's events and accounts are never read.
    expect(await savedAccountsFor(db, other.user.id, rows)).toEqual(new Map());
  });

  it("is on the review queue", async () => {
    const { user, app } = await seedApplication(db, { jobUrl: `https://${HOST}/en-US/careers/job/9`, jobUrlNormalized: `${HOST}/careers/job/9` });
    await account(user.id, HOST, "ACTIVE");
    await transitionApplication(db, { id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
    await transitionApplication(db, { id: app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "WORKDAY_ACCOUNT" });
    expect((await getReviewQueue(db, user.id)).awaiting[0]).toMatchObject({ savedAccount: "ACTIVE" });
  });
});
