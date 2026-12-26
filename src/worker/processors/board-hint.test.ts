import { describe, expect, it } from "vitest";
import { jobPostings, jobSources } from "@/db/schema";
import { createTestDb } from "@/test/pglite";
import { loadBoardHint } from "./board-hint";

describe("the board already known for a posting", () => {
  it("is found by the job's link or its gh_jid on the same site, and never guessed", async () => {
    const { db } = await createTestDb();
    const [source] = await db.insert(jobSources).values({ ats: "GREENHOUSE", slug: "mongodb", label: "MongoDB" }).returning();
    const url = "https://www.mongodb.example.test/careers/job?gh_jid=8383896";
    await db.insert(jobPostings).values({ sourceId: source!.id, externalId: "8383896", title: "Engineer", url, urlNormalized: url });
    const board = { board: "mongodb", eu: false };
    expect(await loadBoardHint(db, url)).toEqual(board);
    expect(await loadBoardHint(db, "https://www.mongodb.example.test/careers/jobs/8383896?gh_jid=8383896")).toEqual(board);
    expect(await loadBoardHint(db, "https://other.example.test/jobs?gh_jid=8383896")).toBeUndefined();
    expect(await loadBoardHint(db, "https://www.mongodb.example.test/careers/job")).toBeUndefined();
  });
});
