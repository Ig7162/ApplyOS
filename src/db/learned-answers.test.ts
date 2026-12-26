import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, seedApplication } from "@/test/pglite";
import type { CapturedAnswer } from "@/domain/learned-answers";
import { deleteLearnedAnswer, listLearnedAnswers, markLearnedAnswerUsed, saveLearnedAnswers, updateLearnedAnswer } from "./learned-answers";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const team = (value: string): CapturedAnswer => ({ label: "Preferred team *", labelKey: "preferred team", kind: "select", values: [value], optionsSeen: ["Platform", "Growth"] });

describe("learned answers", () => {
  it("upserts, latest wins, refuses sensitive ones, and scopes everything by owner", async () => {
    const a = await seedApplication(t.db);
    const b = await seedApplication(t.db);

    await saveLearnedAnswers(t.db, a.user.id, a.app.id, [team("Platform")]);
    await saveLearnedAnswers(t.db, a.user.id, a.app.id, [team("Growth"), { label: "Desired salary", labelKey: "desired salary", kind: "text", values: ["100000"] }]);
    const [row, ...rest] = await listLearnedAnswers(t.db, a.user.id);
    expect(rest).toEqual([]);
    expect(row).toMatchObject({ labelKey: "preferred team", values: ["Growth"], timesUsed: 0 });
    const id = row?.id ?? "";

    // Another user: cannot write through this application, see, edit, count or delete.
    expect(await saveLearnedAnswers(t.db, b.user.id, a.app.id, [team("Platform")])).toBe(0);
    expect(await listLearnedAnswers(t.db, b.user.id)).toEqual([]);
    expect(await updateLearnedAnswer(t.db, b.user.id, id, ["Platform"])).toBe(false);
    await markLearnedAnswerUsed(t.db, b.user.id, id);
    expect(await deleteLearnedAnswer(t.db, b.user.id, id)).toBe(false);

    await markLearnedAnswerUsed(t.db, a.user.id, id);
    expect(await updateLearnedAnswer(t.db, a.user.id, id, ["Not an option"])).toBe(false);
    expect(await updateLearnedAnswer(t.db, a.user.id, id, ["Platform"])).toBe(true);
    expect((await listLearnedAnswers(t.db, a.user.id))[0]).toMatchObject({ values: ["Platform"], timesUsed: 1 });
    expect(await deleteLearnedAnswer(t.db, a.user.id, id)).toBe(true);
  });
});
