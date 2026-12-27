import { afterAll, beforeAll, describe, expect, it } from "vitest";
import pino from "pino";
import { createTestDb, seedApplication, type TestDb } from "@/test/pglite";
import { contactInputSchema, type ImportedContact } from "@/domain/contacts";
import { processReferralDraft } from "@/worker/processors/referral-draft";
import type { AiRuntime } from "@/worker/ai/session";
import { contactsAtCompany, countContactsByCompany, deleteAllContacts, deleteContact, getContact, importContacts, listContacts, saveContact } from "./contacts";
import { createReferralAsk, deleteReferralAsk, listReferralAsks, setReferralStatus } from "./referral-asks";

let ctx: Awaited<ReturnType<typeof createTestDb>>;
let db: TestDb;
beforeAll(async () => {
  ctx = await createTestDb();
  db = ctx.db;
});
afterAll(async () => ctx.close());

const person = (over: Partial<ImportedContact> = {}): ImportedContact => ({
  firstName: "Ana", lastName: "Lee", company: "Acme, Inc.", title: "Software Engineer",
  profileUrl: "https://www.linkedin.com/in/ana", email: null, connectedOn: "2024-03-07", ...over,
});
const form = (over: Record<string, unknown> = {}) =>
  contactInputSchema.parse({ firstName: "Ana", lastName: "Lee", company: "Acme", title: "Eng", profileUrl: "", email: "", relationship: "coworker", uncwAlum: true, notes: "n", ...over });

const user = async () => (await seedApplication(db)).user.id;

describe("contacts", () => {
  it("imports, dedupes, and keeps the user's own fields on re-import", async () => {
    const me = await user();
    const rows = [person(), person(), person({ profileUrl: null, firstName: "Bo" })];
    expect(await importContacts(db, me, rows)).toEqual({ added: 2, updated: 0, unchanged: 1 });
    const [ana] = (await contactsAtCompany(db, me, "ACME")).filter((c) => c.firstName === "Ana");
    await saveContact(db, me, form({ profileUrl: ana.profileUrl }), ana.id);

    expect(await importContacts(db, me, [person({ title: "Manager" }), person({ profileUrl: null, firstName: "Bo" })])).toEqual({ added: 0, updated: 1, unchanged: 1 });
    expect(await getContact(db, me, ana.id)).toMatchObject({ title: "Manager", relationship: "coworker", uncwAlum: true, notes: "n" });
    expect((await countContactsByCompany(db, me, ["Acme LLC", "Other"])).get("Acme LLC")).toBe(2);
  });

  it("scopes every read and write to the owner", async () => {
    const me = await user();
    const other = await user();
    await importContacts(db, me, [person()]);
    const [mine] = await contactsAtCompany(db, me, "Acme");
    const { ask } = (await createReferralAsk(db, me, { contactId: mine.id, role: "SWE", channel: "LINKEDIN" }))!;

    expect(await contactsAtCompany(db, other, "Acme")).toEqual([]);
    expect(await countContactsByCompany(db, other, ["Acme"])).toEqual(new Map());
    expect((await listContacts(db, other)).total).toBe(0);
    expect(await getContact(db, other, mine.id)).toBeNull();
    expect(await saveContact(db, other, form(), mine.id)).toEqual({ ok: false, reason: "NOT_FOUND" });
    expect(await createReferralAsk(db, other, { contactId: mine.id, role: "SWE", channel: "LINKEDIN" })).toBeNull();
    expect(await listReferralAsks(db, other, [mine.id])).toEqual([]);
    expect(await setReferralStatus(db, other, ask.id, "REFERRED")).toBe(false);
    await deleteReferralAsk(db, other, ask.id);
    await deleteContact(db, other, mine.id);
    await deleteAllContacts(db, other);
    expect((await listReferralAsks(db, me, [mine.id]))[0]?.status).toBe("DRAFT");

    await deleteAllContacts(db, me);
    expect(await listReferralAsks(db, me, [mine.id])).toEqual([]);
  });

  it("refuses a second contact with the same profile link", async () => {
    const me = await user();
    const input = form({ profileUrl: "https://linkedin.com/in/Dup/" });
    expect(await saveContact(db, me, input)).toEqual({ ok: true });
    expect(await saveContact(db, me, input)).toEqual({ ok: false, reason: "DUPLICATE_URL" });
  });
});

describe("referral drafts", () => {
  const log = pino({ level: "silent" });
  const ai = (text: string): AiRuntime => ({
    createSession: (_u, context, facts) => ({ context, facts, usage: () => ({ calls: 0, byProvider: {} }), ask: async () => ({ ok: true, text, provider: "gemini" }) }),
  });
  async function draft() {
    const me = await user();
    await importContacts(db, me, [person()]);
    const [c] = await contactsAtCompany(db, me, "Acme");
    const input = { contactId: c.id, role: "SWE", channel: "LINKEDIN" as const };
    const first = (await createReferralAsk(db, me, input))!;
    return { me, input, first, latest: async () => (await listReferralAsks(db, me, [c.id]))[0] };
  }
  const reply = JSON.stringify({ message: "Hi Ana, would you be open to referring me for the SWE role at Acme?" });

  it("saves a template at once and keeps it when AI is off or unusable", async () => {
    const { me, input, first, latest } = await draft();
    expect(first.created).toBe(true);
    expect(first.ask).toMatchObject({ source: "template", status: "DRAFT" });
    expect((await createReferralAsk(db, me, input))!.created).toBe(false);
    const data = { userId: me, referralAskId: first.ask.id };
    await processReferralDraft({ data }, { db, ai: null, log });
    await processReferralDraft({ data }, { db, ai: ai("not json"), log });
    expect((await latest()).message).toBe(first.ask.message);
  });

  it("replaces an untouched template with a valid model draft, but not one already marked sent", async () => {
    const a = await draft();
    await processReferralDraft({ data: { userId: a.me, referralAskId: a.first.ask.id } }, { db, ai: ai(reply), log });
    expect(await a.latest()).toMatchObject({ source: "ai", message: JSON.parse(reply).message });

    const b = await draft();
    await setReferralStatus(db, b.me, b.first.ask.id, "SENT_BY_USER");
    await processReferralDraft({ data: { userId: b.me, referralAskId: b.first.ask.id } }, { db, ai: ai(reply), log });
    expect((await b.latest()).source).toBe("template");
  });
});
