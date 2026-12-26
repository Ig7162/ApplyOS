import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listLearnedAnswers } from "@/db/learned-answers";
import { saveRunReport } from "@/db/run-reports";
import { reportEntry } from "@/domain/fill-report";
import { createTestDb, seedApplication } from "@/test/pglite";
import { saveTopAnswersAction } from "./actions";

const state = vi.hoisted(() => ({ userId: "", db: undefined as unknown, redirected: "" }));
vi.mock("@/db", () => ({
  get db() {
    return state.db;
  },
}));
vi.mock("@/lib/session", () => ({ verifySession: async () => ({ userId: state.userId }) }));
vi.mock("@/lib/report-keyring", () => ({ reportKeyring: () => null }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => void (state.redirected = url) }));

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
  state.db = t.db;
});
afterAll(() => t.close());

async function asked() {
  const s = await seedApplication(t.db);
  const entry = (label: string, kind: string, options?: string[]) =>
    reportEntry({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none", ...(options ? { options } : {}) });
  await saveRunReport(t.db, {
    userId: s.user.id, applicationId: s.app.id, attempt: s.app.attemptCount,
    entries: [entry("Favorite team", "select", ["Growth", "Core"]), entry("Editor of choice", "text"), entry("Signature", "text")],
  }, null);
  return s.user.id;
}
const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.append(k, v);
  return f;
};
const all = {
  "a:favorite team|choice": "Core",
  "a:editor of choice|text": "Vim",
  "a:signature|text": "T P",
  "a:never asked|text": "x",
  label: "Signature",
  kind: "text",
};

describe("saveTopAnswersAction", () => {
  it("saves with the server's label and kind, and refuses blocked or unknown questions", async () => {
    state.userId = await asked();
    await saveTopAnswersAction(form(all));
    const saved = await listLearnedAnswers(t.db, state.userId);
    expect(saved.map((a) => [a.label, a.kind, a.values]).sort()).toEqual([["Editor of choice", "text", ["Vim"]], ["Favorite team", "select", ["Core"]]]);
    expect(state.redirected).toBe("/review/questions?saved=2");
  });

  it("saves only the chosen one, and only an offered option", async () => {
    state.userId = await asked();
    await saveTopAnswersAction(form({ ...all, "a:favorite team|choice": "Sales", only: "favorite team|choice" }));
    expect(await listLearnedAnswers(t.db, state.userId)).toEqual([]);
    await saveTopAnswersAction(form({ ...all, only: "editor of choice|text" }));
    expect((await listLearnedAnswers(t.db, state.userId)).map((a) => a.label)).toEqual(["Editor of choice"]);
  });

  it("cannot reach another user's questions", async () => {
    const owner = await asked();
    state.userId = (await seedApplication(t.db)).user.id;
    await saveTopAnswersAction(form(all));
    expect(await listLearnedAnswers(t.db, state.userId)).toEqual([]);
    expect(await listLearnedAnswers(t.db, owner)).toEqual([]);
  });
});
