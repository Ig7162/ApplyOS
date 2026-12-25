import { existsSync } from "node:fs";
import { eq } from "drizzle-orm";
import pino from "pino";
import { chromium, type Browser } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applicationEvents, applications } from "@/db/schema";
import type { FieldFocusOutcome } from "@/domain/field-focus";
import { reportEntry } from "@/domain/fill-report";
import { createTestDb, seedApplication } from "@/test/pglite";
import type { RunSignal } from "@/queue/signals";
import { runSignal } from "@/queue/signals";
import { focusField } from "../automation/field-focus";
import type { PageLike } from "../automation/types";
import { waitForHuman } from "../wait-for-human";
import { focusFieldForUser } from "./field-focus";

let t: Awaited<ReturnType<typeof createTestDb>>;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(() => t.close());

const RECT = { x: 10, y: 20, width: 100, height: 30 };
const LABELS = ["Graduation date", "Cover note", "Start date", "Phone"];

async function seed() {
  const s = await seedApplication(t.db);
  const ids = { userId: s.user.id, applicationId: s.app.id, attempt: s.app.attemptCount };
  await t.db.update(applications).set({ status: "AWAITING_HUMAN", humanActionReason: "UNKNOWN_FIELD", startedAt: new Date() }).where(eq(applications.id, s.app.id));
  await t.db.insert(applicationEvents).values({ applicationId: s.app.id, fromStatus: "RUNNING", toStatus: "AWAITING_HUMAN", actor: "WORKER" });
  const entries = LABELS.map((label) => reportEntry({ label, kind: "text", required: true, outcome: "NEEDS_YOU", source: "none" }));
  const set = vi.fn(async () => "OK" as const);
  const focus = vi.fn(async (): Promise<FieldFocusOutcome> => ({ status: "FOUND", rect: RECT, password: false }));
  const request = (over: object = {}) => ({ kind: "FOCUS_FIELD" as const, label: "Cover note", attempt: ids.attempt, actor: "USER" as const, userId: ids.userId, at: new Date().toISOString(), ...over });
  const run = (over: object = {}, look: (label: string) => Promise<FieldFocusOutcome> = focus) =>
    focusFieldForUser({ db: t.db, redis: { set } as never, ...ids, request: request(over), entries, focus: look, log: pino({ level: "silent" }) });
  const stored = () => (set.mock.calls as unknown as [string, string, string, number][]).map(([key, value, , ttl]) => ({ key, value: JSON.parse(value) as unknown, ttl }));
  return { ...ids, run, focus, set, stored };
}

describe("focusFieldForUser", () => {
  it("answers the owner, briefly, with where the field is", async () => {
    const s = await seed();
    expect(await s.run()).toBe("FOUND");
    expect(s.focus).toHaveBeenCalledWith("Cover note");
    const [answer] = s.stored();
    expect(answer).toMatchObject({ value: { status: "FOUND", rect: RECT }, ttl: 60 });
    expect(answer!.key).toContain(s.userId);
  });

  it("never looks for another user, attempt, status or unknown label", async () => {
    const s = await seed();
    expect(await s.run({ userId: "00000000-0000-4000-8000-000000000000" })).toBe("REFUSED");
    expect(s.set).not.toHaveBeenCalled();
    expect(await s.run({ attempt: s.attempt + 1 })).toBe("REFUSED");
    expect(await s.run({ label: "Not in the report" })).toBe("REFUSED");
    await t.db.update(applications).set({ status: "RUNNING", humanActionReason: null }).where(eq(applications.id, s.applicationId));
    expect(await s.run()).toBe("REFUSED");
    expect(s.focus).not.toHaveBeenCalled();
  });

  it("tells a missing field from one on another page", async () => {
    const s = await seed();
    expect(await s.run({}, async () => ({ status: "NOT_FOUND", present: ["Graduation date", "Start date", "Phone"] }))).toBe("NOT_FOUND");
    expect(await s.run({}, async () => ({ status: "NOT_FOUND", present: ["Something else"] }))).toBe("OTHER_PAGE");
    expect(await s.run({}, async () => ({ status: "NOT_FOUND" }))).toBe("OTHER_PAGE");
  });
});

describe("the FOCUS_FIELD signal", () => {
  it("carries a label and a user, nothing else, and reaches only its own attempt", async () => {
    const signal = { kind: "FOCUS_FIELD", label: "Cover note", attempt: 1, actor: "USER", userId: "00000000-0000-4000-8000-000000000000", at: "2026-01-01T00:00:00.000Z" };
    expect(runSignal.parse({ ...signal, values: ["x"] })).toEqual(signal);
    expect(runSignal.safeParse({ ...signal, actor: "SYSTEM" }).success).toBe(false);
    const seen: string[] = [];
    let reads = 0;
    const outcome = await waitForHuman({
      readSignals: async () => ({
        signals: reads++ === 0 ? [{ ...signal, attempt: 2, label: "old" } as RunSignal, signal as RunSignal] : [{ kind: "CANCEL", attempt: 1, actor: "USER", at: "" }],
        lastId: "1",
      }),
      onFocusField: async (s) => void seen.push(s.label),
      isResolved: async () => false,
      page: {} as PageLike,
      attempt: 1,
      timeoutMs: 5000,
      signal: new AbortController().signal,
      startId: "0",
    });
    expect(outcome).toBe("CANCEL");
    expect(seen).toEqual(["Cover note"]);
  });
});

const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"].find((p) => p !== undefined && existsSync(p));

describe.skipIf(!executablePath)("focusField in a real browser", () => {
  let browser: Browser;
  beforeAll(async () => {
    browser = await chromium.launch({ executablePath: executablePath!, args: ["--no-sandbox"] });
  }, 60_000);
  afterAll(async () => void (await browser?.close()));

  const target = (label: string, selector: string, optionSelectors?: string[]) => ({ label, kind: "text", eeo: false, selector, optionSelectors, write: vi.fn(async () => {}) });

  it("scrolls to the field and says where it is, without touching it", async () => {
    const page = await browser.newPage({ viewport: null });
    await page.setContent(`<body style="margin:0"><div style="height:3000px"></div>
      <input id="a" style="display:block;margin-left:40px;width:300px;height:30px"><label style="display:block;width:200px;height:30px"><input id="hidden" type="file" style="display:none">Attach</label>
      <input id="pw" type="password"><div style="height:3000px"></div>
      <script>window.seen=[];for(const t of ["click","mousedown","focusin","keydown","input","change"])addEventListener(t,()=>seen.push(t),true)</script></body>`);
    const targets = [target("Name", "#a"), target("Resume", "#hidden"), target("Password", "#pw"), target("Twice", "#a"), target("Twice", "#pw"), target("Gone", "#nope")];
    const on = { page: page as unknown as PageLike, targets: async () => targets };

    const found = await focusField("Name", on);
    expect(found).toMatchObject({ status: "FOUND", password: false });
    const seen = await page.evaluate(() => ({ y: scrollY, rect: document.querySelector("#a")!.getBoundingClientRect().toJSON() as DOMRect, top: screenY + outerHeight - innerHeight - (outerWidth - innerWidth) / 2 }));
    expect(seen.y).toBeGreaterThan(2000);
    if (found.status === "FOUND") expect(Math.abs(found.rect.y - (seen.top + seen.rect.y))).toBeLessThan(2);
    expect(await focusField("Resume", on)).toMatchObject({ status: "FOUND", rect: { width: 200 } });
    expect(await focusField("Password", on)).toMatchObject({ status: "FOUND", password: true });
    for (const label of ["Twice", "Gone", "Nothing"]) expect((await focusField(label, on)).status).toBe("NOT_FOUND");

    expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([]);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    for (const f of targets) expect(f.write).not.toHaveBeenCalled();
    await page.close();
  }, 30_000);
});
