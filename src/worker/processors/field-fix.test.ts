import { eq } from "drizzle-orm";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { listLearnedAnswers } from "@/db/learned-answers";
import { applicationEvents, applications } from "@/db/schema";
import { reportEntry } from "@/domain/fill-report";
import type { RecheckField } from "@/domain/fill-recheck";
import { createTestDb, seedApplication } from "@/test/pglite";
import { actorWrite, fixField } from "../automation/field-fix";
import { GuardedActor } from "../automation/greenhouse/actions";
import type { LocatorLike, PageLike } from "../automation/types";
import { fillFieldForUser } from "./field-fix";
import { createReportBuffer } from "./report-buffer";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const SECRET = "Zyzzyva-answer";

/** A page of two text inputs that records every action on it. */
function fakePage() {
  const values: Record<string, string> = { "#editor": "", "#other": "" };
  const acted: string[] = [];
  const locator = (selector: string) =>
    ({
      fill: async (v: string) => {
        acted.push(`fill ${selector}`);
        values[selector] = v;
      },
      inputValue: async () => values[selector] ?? "",
      click: async () => void acted.push(`click ${selector}`),
      press: async () => void acted.push(`press ${selector}`),
    }) as unknown as LocatorLike;
  const page = { url: () => "https://x.test", locator } as unknown as PageLike;
  const actor = new GuardedActor(page, { fieldTimeoutMs: 1000, optionWaitMs: 100, sleep: async () => {} });
  const fields = [
    { label: "Favorite editor", kind: "text", selector: "#editor" },
    { label: "Other thing", kind: "text", selector: "#other" },
  ];
  const read = async (): Promise<RecheckField[]> =>
    fields.map((f) => ({ label: f.label, kind: f.kind, required: true, eeo: false, filled: values[f.selector] !== "", value: values[f.selector] }));
  const fill = (request: { label: string; kind: string; values: string[] }) =>
    fixField(request, { read, sleep: async () => {}, targets: async () => fields.map((f) => ({ label: f.label, kind: f.kind, eeo: false, write: actorWrite(actor, f) })) });
  return { values, acted, fill };
}

async function seed() {
  const s = await seedApplication(t.db);
  const ids = { userId: s.user.id, applicationId: s.app.id, attempt: s.app.attemptCount };
  await t.db.update(applications).set({ status: "AWAITING_HUMAN", humanActionReason: "UNKNOWN_FIELD", startedAt: new Date() }).where(eq(applications.id, s.app.id));
  await t.db.insert(applicationEvents).values({ applicationId: s.app.id, fromStatus: "RUNNING", toStatus: "AWAITING_HUMAN", actor: "WORKER" });
  const lines: string[] = [];
  const log = pino({ level: "debug" }, { write: (line: string) => void lines.push(line) });
  const report = createReportBuffer({ db: t.db, ...ids, log, keyring: () => null });
  for (const [label, kind] of [["Favorite editor", "text"], ["Signature", "text"]] as const) {
    report.add(reportEntry({ label, kind, required: true, outcome: "NEEDS_YOU", source: "none" }));
  }
  const request = (over: object = {}) => ({
    kind: "FILL_FIELD" as const, label: "Favorite editor", fieldKind: "text", values: [SECRET], attempt: ids.attempt, actor: "USER" as const,
    userId: ids.userId, at: new Date().toISOString(), ...over,
  });
  const run = (over: object, fill: ReturnType<typeof fakePage>["fill"], input: string | null = null) =>
    fillFieldForUser({ db: t.db, redis: { get: async () => input }, ...ids, request: request(over), fill, report, signal: new AbortController().signal, log });
  return { ...ids, report, run, lines };
}

describe("fillFieldForUser", () => {
  it("fills only that field, reads it back, reports and learns it, and never logs the value", async () => {
    const s = await seed();
    const page = fakePage();
    expect(await s.run({}, page.fill)).toBe("FILLED");
    expect(page.acted).toEqual(["fill #editor"]);
    expect(page.values["#other"]).toBe("");
    expect(s.report.entries().find((e) => e.label === "Favorite editor")).toMatchObject({ outcome: "FILLED", source: "you", fix: { state: "FILLED" } });
    expect((await listLearnedAnswers(t.db, s.userId)).map((a) => a.values)).toEqual([[SECRET]]);
    expect(s.lines.join("")).not.toContain(SECRET);
  });

  it("refuses other fields, kinds, blocked questions, users and finished waits without touching the page", async () => {
    const s = await seed();
    const fill = vi.fn(async () => true);
    for (const over of [{ label: "Other thing" }, { fieldKind: "select" }, { label: "Signature" }, { userId: "00000000-0000-4000-8000-000000000000" }, { attempt: s.attempt + 1 }]) {
      expect(await s.run(over, fill)).toBe("REFUSED");
    }
    await t.db.update(applications).set({ status: "RUNNING", humanActionReason: null }).where(eq(applications.id, s.applicationId));
    expect(await s.run({}, fill)).toBe("REFUSED");
    expect(fill).not.toHaveBeenCalled();
  });

  it("waits while a CONTROL session is typing", async () => {
    const s = await seed();
    const fill = vi.fn(async () => true);
    expect(await s.run({}, fill, String(Date.now() - 2000))).toBe("BUSY");
    expect(fill).not.toHaveBeenCalled();
    expect(s.report.entries().find((e) => e.label === "Favorite editor")).toMatchObject({ outcome: "NEEDS_YOU", fix: { state: "BUSY" } });
  });

  it("reports a fill that does not stick", async () => {
    const s = await seed();
    expect(await s.run({}, async () => false)).toBe("FAILED");
    expect(s.report.entries().find((e) => e.label === "Favorite editor")).toMatchObject({ outcome: "FAILED", fix: { state: "FAILED" } });
    expect(await listLearnedAnswers(t.db, s.userId)).toEqual([]);
  });
});

describe("changing an answered field", () => {
  const answered = { label: "Favorite editor", kind: "text", required: false, outcome: "FILLED", source: "profile", value: "Old" } as const;

  it("replaces the answer and records it as the user's", async () => {
    const s = await seed();
    s.report.replace((e) => e.label === answered.label, reportEntry(answered));
    const page = fakePage();
    page.values["#editor"] = "Old";
    expect(await s.run({}, page.fill)).toBe("FILLED");
    expect(page.values["#editor"]).toBe(SECRET);
    expect(s.report.entries().find((e) => e.label === answered.label)).toMatchObject({ outcome: "FILLED", source: "you", value: SECRET });
  });

  it("stays answered, without a value, when the change fails", async () => {
    const s = await seed();
    s.report.replace((e) => e.label === answered.label, reportEntry(answered));
    const fill = vi.fn(async () => false);
    expect(await s.run({}, fill)).toBe("FAILED");
    expect(fill).toHaveBeenCalledWith(expect.objectContaining({ replace: true }));
    const after = s.report.entries().find((e) => e.label === answered.label);
    expect(after).toMatchObject({ outcome: "FILLED", source: "profile", fix: { state: "FAILED" } });
    expect(after?.value).toBeUndefined();
  });

  it("never adds to a many-valued field", async () => {
    const write = vi.fn(async () => {});
    const targets = async () => [{ label: "Teams", kind: "combobox", eeo: false, multi: true, write }];
    expect(await fixField({ label: "Teams", kind: "combobox", values: ["Web"], replace: true }, { targets, read: async () => [] })).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});

describe("a consent box the user agreed to", () => {
  const WORDING = "I have read the Privacy Notice and agree to it.";

  function box(label: string) {
    let ticked = false;
    const acted: string[] = [];
    const locator = (selector: string) =>
      ({ check: async () => { acted.push(`check ${selector}`); ticked = true; }, isChecked: async () => ticked }) as unknown as LocatorLike;
    const actor = new GuardedActor({ url: () => "https://x.test", locator } as unknown as PageLike, { fieldTimeoutMs: 1000, optionWaitMs: 100, sleep: async () => {} });
    const fill = (request: Parameters<typeof fixField>[0]) =>
      fixField(request, {
        sleep: async () => {},
        read: async () => [{ label, kind: "checkbox", required: true, eeo: false, filled: ticked }],
        targets: async () => [{ label, kind: "checkbox", eeo: false, write: actorWrite(actor, { selector: "#agree", kind: "checkbox" }) }],
      });
    return { acted, fill };
  }

  it("is ticked only with the whole wording unchanged, and never without consent", async () => {
    const page = box(WORDING);
    const request = { label: WORDING, kind: "checkbox", values: ["I agree"] };
    expect(await page.fill(request)).toBe(false);
    expect(await page.fill({ ...request, consent: "Something else" })).toBe(false);
    expect(page.acted).toEqual([]);
    expect(await page.fill({ ...request, consent: WORDING })).toBe(true);
    expect(page.acted).toEqual(["check #agree"]);
  });

  it("is re-checked by the worker, reported as the user's, and never learned", async () => {
    const s = await seed();
    s.report.add(reportEntry({ label: WORDING, kind: "checkbox", required: true, outcome: "NEEDS_YOU", source: "none" }));
    s.report.add(reportEntry({ label: "I agree to arbitration", kind: "checkbox", required: true, outcome: "NEEDS_YOU", source: "none" }));
    const page = box(WORDING);
    const tick = { label: WORDING, fieldKind: "checkbox", values: ["I agree"] };
    expect(await s.run({ ...tick, label: "I agree to arbitration" }, page.fill)).toBe("REFUSED");
    expect(await s.run({ ...tick, values: ["yes"] }, page.fill)).toBe("REFUSED");
    expect(await s.run(tick, page.fill)).toBe("FILLED");
    expect(s.report.entries().find((e) => e.label === WORDING)).toMatchObject({ outcome: "FILLED", source: "you" });
    expect(await listLearnedAnswers(t.db, s.userId)).toEqual([]);
  });
});

describe("a degree list the saved level cannot settle", () => {
  it("says why it was left to the user, once the choices are known", () => {
    const report = createReportBuffer({ db: {} as never, userId: "u", applicationId: "a", attempt: 0, log: pino({ level: "silent" }), keyring: () => null });
    report.saved({ fullName: "A B", email: "a@b.test", degree: "Bachelor's Degree" });
    report.add(reportEntry({ label: "Degree", kind: "combobox", required: true, outcome: "NEEDS_YOU", source: "none" }));
    expect(report.entries()[0]?.note).toBeUndefined();
    report.options([{ label: "Degree", kind: "combobox", required: true, filled: false, eeo: false, options: ["Bachelor of Arts", "Bachelor of Science"] }]);
    expect(report.entries()[0]?.note).toBe("Your profile says Bachelor's. Which one is it?");
  });
});
