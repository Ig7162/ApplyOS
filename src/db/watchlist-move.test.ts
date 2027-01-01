import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as schema from "@/db/schema";
import { createTestDb, type TestDb } from "@/test/pglite";
import { listWatchCompanies, moveWatchToBoard, suggestCompanies } from "./watchlist";

let testDb: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;

async function user(email: string): Promise<string> {
  const [u] = await db.insert(schema.users).values({ email }).returning();
  return u!.id;
}
async function watch(userId: string, token: string, over: Partial<typeof schema.jobWatchCompanies.$inferInsert> = {}): Promise<string> {
  const [w] = await db.insert(schema.jobWatchCompanies).values({ userId, ats: "GREENHOUSE", token, name: token, lastStatus: "NOT_FOUND", ...over }).returning();
  return w!.id;
}

beforeAll(async () => {
  testDb = await createTestDb();
  db = testDb.db;
});
afterAll(() => testDb.close());

describe("moving a watch to the company's current board", () => {
  it("changes the row, clears the failure and remembers the old board as removed", async () => {
    const userId = await user("move@example.com");
    const id = await watch(userId, "acme");
    expect(await moveWatchToBoard(db, userId, id, { ats: "ASHBY", token: "acme" })).toBe("moved");
    expect(await listWatchCompanies(db, userId)).toMatchObject([{ id, ats: "ASHBY", token: "acme", name: "acme", lastStatus: null, enabled: true }]);
    const [source] = await db.select().from(schema.jobSources).where(eq(schema.jobSources.ats, "ASHBY"));
    expect(source).toMatchObject({ slug: "acme", enabled: true });
    // Discovery must not offer the dead board again.
    expect(await suggestCompanies(db, userId, [{ ats: "GREENHOUSE", token: "acme", links: 1 }])).toBe(0);
  });

  it("keeps a real name, and takes the board's published one when there is one", async () => {
    const userId = await user("name@example.com");
    const kept = await watch(userId, "one", { name: "One Corp" });
    await moveWatchToBoard(db, userId, kept, { ats: "ASHBY", token: "onehq" });
    const slug = await watch(userId, "two");
    await moveWatchToBoard(db, userId, slug, { ats: "ASHBY", token: "twohq" });
    const published = await watch(userId, "three");
    await moveWatchToBoard(db, userId, published, { ats: "GREENHOUSE", token: "threehq" }, "Three Inc");
    expect((await listWatchCompanies(db, userId)).map((r) => r.name).sort()).toEqual(["One Corp", "Three Inc", "twohq"]);
  });

  it("drops the broken row when that board is already watched", async () => {
    const userId = await user("dup@example.com");
    const id = await watch(userId, "dup");
    await watch(userId, "dup", { ats: "ASHBY", lastStatus: "OK" });
    expect(await moveWatchToBoard(db, userId, id, { ats: "ASHBY", token: "dup" })).toBe("already_watched");
    expect(await listWatchCompanies(db, userId)).toMatchObject([{ ats: "ASHBY", token: "dup" }]);
  });

  it("is scoped to the owner", async () => {
    const owner = await user("owner@example.com");
    const id = await watch(owner, "mine");
    expect(await moveWatchToBoard(db, await user("other@example.com"), id, { ats: "ASHBY", token: "mine" })).toBe("not_found");
    expect(await listWatchCompanies(db, owner)).toMatchObject([{ ats: "GREENHOUSE", lastStatus: "NOT_FOUND" }]);
  });
});
