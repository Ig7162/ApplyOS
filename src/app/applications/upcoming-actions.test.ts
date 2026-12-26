import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listLearnedAnswers } from "@/db/learned-answers";
import { saveRunReport } from "@/db/run-reports";
import { applications } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import { createTestDb, seedApplication } from "@/test/pglite";
import { saveUpcomingAnswersAction } from "./upcoming-actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/report-keyring", () => ({ reportKeyring: () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());

/** An application whose own past report (not live) feeds its forecast. */
async function parked() {
  const s = await seedApplication(t.db);
  await t.db.update(applications).set({ status: "FAILED", failureCode: "PREPARED", failureReason: "Prepared", failedAt: new Date() }).where(eq(applications.id, s.app.id));
  const entry = (label: string, kind: string) => reportEntry({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none" });
  await saveRunReport(t.db, { userId: s.user.id, applicationId: s.app.id, attempt: s.app.attemptCount, entries: [entry("Favorite team", "select"), entry("Desired salary", "text")] }, null);
  return { userId: s.user.id, id: s.app.id };
}
const form = (applicationId: string, answers: Record<string, string>) => {
  const f = new FormData();
  f.set("applicationId", applicationId);
  for (const [labelKey, value] of Object.entries(answers)) {
    f.append("labelKey", labelKey);
    f.append("value", value);
  }
  return f;
};

describe("saveUpcomingAnswersAction", () => {
  it("saves forecast answers with the server's label and kind", async () => {
    const mine = await parked();
    state.userId = mine.userId;
    await saveUpcomingAnswersAction(form(mine.id, { "favorite team": "Growth", "desired salary": "100000", "never asked": "x" }));
    expect(await listLearnedAnswers(t.db, mine.userId)).toMatchObject([{ label: "Favorite team", kind: "select", values: ["Growth"] }]);
  });

  it("does nothing for another user's application or bad input", async () => {
    const mine = await parked();
    const other = await parked();
    state.userId = other.userId;
    await saveUpcomingAnswersAction(form(mine.id, { "favorite team": "Growth" }));
    state.userId = mine.userId;
    await saveUpcomingAnswersAction(form("not-a-uuid", { "favorite team": "Growth" }));
    await saveUpcomingAnswersAction(form(mine.id, { "favorite team": "x".repeat(400) }));
    await saveUpcomingAnswersAction(form(mine.id, { "favorite team": "me@example.test" }));
    expect(await listLearnedAnswers(t.db, mine.userId)).toEqual([]);
    expect(await listLearnedAnswers(t.db, other.userId)).toEqual([]);
  });
});
