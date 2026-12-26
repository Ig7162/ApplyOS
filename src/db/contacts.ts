import { and, asc, count, desc, eq, ilike, inArray, ne, or, sql } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { contacts, type Contact } from "@/db/schema";
import { companyKey, rankContacts } from "@/domain/company-match";
import { MAX_CONTACTS, type ContactInput, type ImportedContact } from "@/domain/contacts";

/** Warm-intro contacts. Personal data: every query is scoped by owner and nothing here logs. */

export interface ImportResult {
  added: number;
  updated: number;
  /** Already there without a profile link, repeated in the file, or over the account limit. */
  unchanged: number;
}

const CHUNK = 500;
const personKey = (c: { firstName: string; lastName: string; company: string }) =>
  JSON.stringify([c.firstName.toLowerCase(), c.lastName.toLowerCase(), companyKey(c.company)]);

/**
 * Re-importing updates people by profile link (their relationship, notes and UNCW flag are kept). Rows without a link
 * are matched by name and company and left as they are.
 */
export async function importContacts(db: Db, userId: string, rows: readonly ImportedContact[]): Promise<ImportResult> {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select({ firstName: contacts.firstName, lastName: contacts.lastName, company: contacts.company, profileUrl: contacts.profileUrl })
      .from(contacts)
      .where(eq(contacts.userId, userId));
    const urls = new Set(existing.flatMap((c) => (c.profileUrl ? [c.profileUrl] : [])));
    const people = new Set(existing.map(personKey));
    let room = MAX_CONTACTS - existing.length;
    const linked = new Map<string, ImportedContact>();
    const unlinked: ImportedContact[] = [];
    let added = 0;
    let updated = 0;
    for (const row of rows) {
      if (row.profileUrl) {
        if (linked.has(row.profileUrl)) continue;
        if (urls.has(row.profileUrl)) updated++;
        else if (room > 0) {
          room--;
          added++;
        } else continue;
        linked.set(row.profileUrl, row);
      } else {
        const key = personKey(row);
        if (people.has(key) || room <= 0) continue;
        people.add(key);
        room--;
        added++;
        unlinked.push(row);
      }
    }
    const toValues = (c: ImportedContact) => ({ ...c, userId, companyKey: companyKey(c.company), source: "csv" as const });
    const withUrl = [...linked.values()].map(toValues);
    for (let i = 0; i < withUrl.length; i += CHUNK) {
      await tx
        .insert(contacts)
        .values(withUrl.slice(i, i + CHUNK))
        .onConflictDoUpdate({
          target: [contacts.userId, contacts.profileUrl],
          targetWhere: sql`${contacts.profileUrl} is not null`,
          set: {
            firstName: sql`excluded.first_name`,
            lastName: sql`excluded.last_name`,
            company: sql`excluded.company`,
            companyKey: sql`excluded.company_key`,
            title: sql`excluded.title`,
            email: sql`coalesce(excluded.email, ${contacts.email})`,
            connectedOn: sql`coalesce(excluded.connected_on, ${contacts.connectedOn})`,
            updatedAt: new Date(),
          },
        });
    }
    const without = unlinked.map(toValues);
    for (let i = 0; i < without.length; i += CHUNK) await tx.insert(contacts).values(without.slice(i, i + CHUNK));
    return { added, updated, unchanged: rows.length - added - updated };
  });
}

export type SaveContactResult = { ok: true } | { ok: false; reason: "DUPLICATE_URL" | "NOT_FOUND" | "LIMIT" };

/** Adds (no id) or edits one contact. */
export async function saveContact(db: Db, userId: string, input: ContactInput, id?: string): Promise<SaveContactResult> {
  if (input.profileUrl) {
    const [dup] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.userId, userId), eq(contacts.profileUrl, input.profileUrl), ...(id ? [ne(contacts.id, id)] : [])))
      .limit(1);
    if (dup) return { ok: false, reason: "DUPLICATE_URL" };
  }
  const values = { ...input, companyKey: companyKey(input.company) };
  if (id) {
    const rows = await db
      .update(contacts)
      .set(values)
      .where(and(eq(contacts.id, id), eq(contacts.userId, userId)))
      .returning({ id: contacts.id });
    return rows.length > 0 ? { ok: true } : { ok: false, reason: "NOT_FOUND" };
  }
  const [{ n }] = await db.select({ n: count() }).from(contacts).where(eq(contacts.userId, userId));
  if (n >= MAX_CONTACTS) return { ok: false, reason: "LIMIT" };
  await db.insert(contacts).values({ ...values, userId, source: "manual" });
  return { ok: true };
}

export async function deleteContact(db: Db, userId: string, id: string): Promise<void> {
  await db.delete(contacts).where(and(eq(contacts.id, id), eq(contacts.userId, userId)));
}

/** Referral asks go with their contacts (cascade). */
export async function deleteAllContacts(db: Db, userId: string): Promise<void> {
  await db.delete(contacts).where(eq(contacts.userId, userId));
}

export const CONTACTS_PAGE_SIZE = 50;

export async function listContacts(db: Db, userId: string, opts: { query?: string; page?: number } = {}): Promise<{ rows: Contact[]; total: number }> {
  const q = opts.query?.trim();
  const like = q ? `%${q.replace(/[\\%_]/g, "\\$&")}%` : undefined;
  const where = and(
    eq(contacts.userId, userId),
    like
      ? or(ilike(contacts.firstName, like), ilike(contacts.lastName, like), ilike(contacts.company, like), ilike(contacts.title, like))
      : undefined,
  );
  const [{ n }] = await db.select({ n: count() }).from(contacts).where(where);
  const rows = await db
    .select()
    .from(contacts)
    .where(where)
    .orderBy(asc(contacts.company), asc(contacts.lastName), desc(contacts.createdAt), asc(contacts.id))
    .limit(CONTACTS_PAGE_SIZE)
    .offset(Math.max(0, (opts.page ?? 1) - 1) * CONTACTS_PAGE_SIZE);
  return { rows, total: n };
}

/** Everyone the user knows at a company, best person to ask first. */
export async function contactsAtCompany(db: Db, userId: string, company: string): Promise<Contact[]> {
  const key = companyKey(company);
  if (!key) return [];
  const rows = await db.select().from(contacts).where(and(eq(contacts.userId, userId), eq(contacts.companyKey, key)));
  return rankContacts(rows);
}

/** For lists: how many people the user knows at each company name (only names with at least one). One query. */
export async function countContactsByCompany(db: Db, userId: string, companies: readonly string[]): Promise<Map<string, number>> {
  const keys = new Map(companies.map((c) => [c, companyKey(c)]));
  const wanted = [...new Set([...keys.values()].filter(Boolean))];
  if (wanted.length === 0) return new Map();
  const rows = await db
    .select({ key: contacts.companyKey, n: count() })
    .from(contacts)
    .where(and(eq(contacts.userId, userId), inArray(contacts.companyKey, wanted)))
    .groupBy(contacts.companyKey);
  const byKey = new Map(rows.map((r) => [r.key, r.n]));
  return new Map([...keys].flatMap(([name, key]) => (byKey.has(key) ? [[name, byKey.get(key)!] as const] : [])));
}

export async function getContact(db: Db, userId: string, id: string): Promise<Contact | null> {
  const [row] = await db.select().from(contacts).where(and(eq(contacts.id, id), eq(contacts.userId, userId))).limit(1);
  return row ?? null;
}
