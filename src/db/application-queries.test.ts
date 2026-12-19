import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { transitionApplication, updateLiveRunnerFields } from "@/db/application-transitions";
import { issueLiveViewToken } from "@/db/live-view-tokens";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { getOwnedLiveSummary } from "./application-queries";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

async function liveApp(awaiting = false) {
  const { app, user } = await seedApplication(db);
  await transitionApplication(db, { id: app.id, from: "QUEUED", to: "RUNNING", actor: "WORKER" });
  await updateLiveRunnerFields(db, app.id, 0, { containerId: "c", runnerHost: `applyos-run-${app.id}`, vncWsPort: 6080 });
  if (awaiting) await transitionApplication(db, { id: app.id, from: "RUNNING", to: "AWAITING_HUMAN", actor: "WORKER", reason: "CAPTCHA" });
  return { app, user };
}

describe("getOwnedLiveSummary", () => {
  it("returns the summary to the owner only", async () => {
    const { app, user } = await liveApp(true);
    const other = await seedApplication(db);
    expect(await getOwnedLiveSummary(db, user.id, app.id)).toMatchObject({ status: "AWAITING_HUMAN", humanActionReason: "CAPTCHA", company: "Acme" });
    expect(await getOwnedLiveSummary(db, other.user.id, app.id)).toBeNull();
  });
});

describe("issueLiveViewToken owner scoping", () => {
  it("issues for the owner and refuses everyone else", async () => {
    const { app, user } = await liveApp();
    const other = await seedApplication(db);
    await expect(issueLiveViewToken(db, app.id, "VIEW", new Date(), other.user.id)).rejects.toThrow();
    const ok = await issueLiveViewToken(db, app.id, "VIEW", new Date(), user.id);
    expect(ok.token).toBeTruthy();
  });

  it("still only issues CONTROL while AWAITING_HUMAN, even for the owner", async () => {
    const running = await liveApp(false);
    await expect(issueLiveViewToken(db, running.app.id, "CONTROL", new Date(), running.user.id)).rejects.toThrow();
    const waiting = await liveApp(true);
    await expect(issueLiveViewToken(db, waiting.app.id, "CONTROL", new Date(), waiting.user.id)).resolves.toBeDefined();
  });
});
