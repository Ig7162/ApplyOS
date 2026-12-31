import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applications, formProofs } from "@/db/schema";
import { isValidStorageKey, newProofKey } from "@/lib/storage";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { fakeProofResult } from "@/test/proof";
import { deleteProof, getProof, listProofs, saveProof } from "./form-proofs";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(() => ctx.close());

async function seeded(ok = true) {
  const s = await seedApplication(db);
  const p = { userId: s.user.id, applicationId: s.app.id, attempt: s.app.attemptCount, result: fakeProofResult(ok) };
  expect(await saveProof(db, p)).toBe(true);
  return p;
}

describe("form proofs", () => {
  it("are read, written and deleted by the owner only", async () => {
    const mine = await seeded();
    const theirs = await seeded();
    expect((await getProof(db, mine.userId, mine.applicationId))?.proven).toBe(true);
    expect(await getProof(db, theirs.userId, mine.applicationId)).toBeNull();
    expect((await listProofs(db, theirs.userId, [mine.applicationId, theirs.applicationId])).size).toBe(1);
    expect(await saveProof(db, { ...mine, userId: theirs.userId, result: fakeProofResult(false) })).toBe(false);
    await deleteProof(db, theirs.userId, mine.applicationId);
    expect(await getProof(db, mine.userId, mine.applicationId)).not.toBeNull();
    await deleteProof(db, mine.userId, mine.applicationId);
    expect(await getProof(db, mine.userId, mine.applicationId)).toBeNull();
  });

  it("an unproven result is never read as proven", async () => {
    const p = await seeded(false);
    expect((await getProof(db, p.userId, p.applicationId))?.proven).toBe(false);
  });

  it("never reads a stored check of a lone email box as proven", async () => {
    const p = await seeded();
    const result = { ...p.result, application: undefined };
    await db.update(formProofs).set({ result: { ...result, pages: [{ ...result.pages[0]!, proven: ["email"] }] } }).where(eq(formProofs.applicationId, p.applicationId));
    expect(await getProof(db, p.userId, p.applicationId)).toMatchObject({ proven: false, result: { problems: ["NOT_APPLICATION"] } });
  });

  it("belongs to one attempt: after a retry the old proof is not shown", async () => {
    const p = await seeded();
    await db.update(applications).set({ attemptCount: p.attempt + 1 }).where(eq(applications.id, p.applicationId));
    expect(await getProof(db, p.userId, p.applicationId)).toBeNull();
  });

  it("keeps its pictures under private keys", () => {
    const key = newProofKey("11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222", 1, 0);
    expect(isValidStorageKey(key)).toBe(true);
    expect(key.startsWith("proofs/11111111-1111-4111-8111-111111111111/")).toBe(true);
  });
});
