import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { listRecentOpsEvents, recordOpsEvent } from "@/db/ops-events";
import { getDiagnosticsFacts } from "@/db/diagnostics-queries";
import { listLongRunningIds } from "@/db/system-queries";
import { createTestDb, seedApplication } from "@/test/pglite";
import { isOpsAdmin } from "./ops-access";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

describe("ops access and queries", () => {
  it("lets only the first account or a listed email in", async () => {
    const a = await seedApplication(t.db);
    const b = await seedApplication(t.db);
    expect(await isOpsAdmin(t.db, { userId: a.user.id, email: a.user.email }, "")).toBe(true);
    expect(await isOpsAdmin(t.db, { userId: b.user.id, email: b.user.email }, "")).toBe(false);
    expect(await isOpsAdmin(t.db, { userId: b.user.id, email: b.user.email }, b.user.email.toUpperCase())).toBe(true);
  });

  it("scopes diagnostics and stuck runs by owner, and stores events", async () => {
    const a = await seedApplication(t.db);
    const b = await seedApplication(t.db);
    expect(await getDiagnosticsFacts(t.db, b.user.id, a.app.id)).toBeNull();
    expect(await getDiagnosticsFacts(t.db, a.user.id, a.app.id)).toMatchObject({ status: "QUEUED", events: [] });
    expect(await listLongRunningIds(t.db, a.user.id, new Date())).toEqual([]);
    await recordOpsEvent(t.db, { check: "egress", action: "restart egress-proxy", result: "ok" });
    expect(await listRecentOpsEvents(t.db)).toMatchObject([{ checkName: "egress", result: "ok" }]);
  });
});
