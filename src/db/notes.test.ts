import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, seedApplication } from "@/test/pglite";
import { listApplications } from "./applications";
import { getNotes, saveNotes } from "./notes";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.close();
});

describe("notes and tags", () => {
  it("saves for the owner only", async () => {
    const a = await seedApplication(t.db);
    const b = await seedApplication(t.db);
    expect(await saveNotes(t.db, a.user.id, a.app.id, { note: "Ask Sam", tags: "dream, nc" })).toEqual({ ok: true });
    expect(await getNotes(t.db, a.user.id, a.app.id)).toEqual({ note: "Ask Sam", tags: ["dream", "nc"] });
    expect((await listApplications(t.db, a.user.id))[0]?.tags).toEqual(["dream", "nc"]);
    expect(await saveNotes(t.db, b.user.id, a.app.id, { note: "mine now", tags: "" })).toMatchObject({ ok: false });
    expect(await getNotes(t.db, b.user.id, a.app.id)).toBeNull();
    expect((await getNotes(t.db, a.user.id, a.app.id))?.note).toBe("Ask Sam");
  });
});
