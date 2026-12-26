import { describe, expect, it } from "vitest";
import { createTestDb, seedApplication } from "@/test/pglite";
import { deleteOldFailureSnapshots, getFailureSnapshot, listRecentFailureSnapshots, saveFailureSnapshot } from "./failure-snapshots";

describe("failure snapshots table", () => {
  it("saves, lists without the owner and deletes after 30 days", async () => {
    const t = await createTestDb();
    try {
      const { user } = await seedApplication(t.db);
      const id = await saveFailureSnapshot(t.db, user.id, { ats: "generic", host: "jobs.example.com", label: "Team", kind: "select", outcome: "DEGRADED:NO_OPTION", structure: { tag: "div" } });
      expect((await getFailureSnapshot(t.db, id))?.structure).toEqual({ tag: "div" });
      const [listed] = await listRecentFailureSnapshots(t.db, new Date(0));
      expect(listed).not.toHaveProperty("userId");
      expect(await deleteOldFailureSnapshots(t.db)).toBe(0);
      expect(await deleteOldFailureSnapshots(t.db, new Date(Date.now() + 31 * 86_400_000))).toBe(1);
    } finally {
      await t.close();
    }
  });
});
