/**
 * The demo mode switch and the user's own values it replaces. Every page, route or action that shows personal data
 * calls `loadDemo(db, userId)` and passes its view model through `demo.mask()` (or `demo.masker` for the finer calls).
 * Read only apart from the switch itself: demo mode never changes stored data.
 */
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/application-transitions";
import { candidateProfiles, userSettings, users, workdayAccounts } from "@/db/schema";
import { contactName, createMasker, demoLink, DEMO, emptyIdentity, type DemoIdentity, type DemoOptions, type Masker } from "@/domain/demo-mask";
import type { SourceResume } from "@/domain/resume-facts";

export interface DemoSettings extends DemoOptions {
  on: boolean;
}

export async function getDemoSettings(db: Db, userId: string): Promise<DemoSettings> {
  const [row] = await db
    .select({ on: userSettings.demoMode, hideSchool: userSettings.demoHideSchool, hideEmployers: userSettings.demoHideEmployers })
    .from(userSettings)
    .where(eq(userSettings.userId, userId))
    .limit(1);
  return row ?? { on: false, hideSchool: false, hideEmployers: false };
}

/** `userId` must come from verifySession(). Only the fields given are changed. */
export async function saveDemoSettings(db: Db, userId: string, patch: Partial<DemoSettings>, now = new Date()): Promise<void> {
  const values = {
    ...(patch.on === undefined ? {} : { demoMode: patch.on }),
    ...(patch.hideSchool === undefined ? {} : { demoHideSchool: patch.hideSchool }),
    ...(patch.hideEmployers === undefined ? {} : { demoHideEmployers: patch.hideEmployers }),
  };
  await db
    .insert(userSettings)
    .values({ userId, ...values })
    .onConflictDoUpdate({ target: userSettings.userId, set: { ...values, updatedAt: now } });
}

/** Loose on purpose: an old or partial row must still be masked. */
const text = z.string().optional().catch(undefined);
const list = <T extends z.ZodTypeAny>(item: T) => z.array(item).catch([]);
const identitySchema = z.object({
  basics: z
    .object({
      fullName: text,
      email: text,
      phone: text,
      location: z.object({ city: text, region: text, postalCode: text }).catch({}),
      links: list(z.object({ url: text })),
    })
    .catch({ location: {}, links: [] }),
  work: list(z.object({ company: text })),
  education: list(z.object({ institution: text })),
});

export async function loadDemoIdentity(db: Db, userId: string): Promise<DemoIdentity> {
  const identity = emptyIdentity();
  const add = (into: string[], value: string | null | undefined) => {
    if (value?.trim()) into.push(value.trim());
  };
  const [user] = await db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, userId)).limit(1);
  add(identity.names, user?.name);
  add(identity.emails, user?.email);
  // Explicit columns: EEO answers are never read here.
  const profiles = await db.select({ resumeData: candidateProfiles.resumeData }).from(candidateProfiles).where(eq(candidateProfiles.userId, userId));
  for (const profile of profiles) {
    const parsed = identitySchema.safeParse(profile.resumeData);
    if (!parsed.success) continue;
    const { basics, work, education } = parsed.data;
    add(identity.names, basics.fullName);
    add(identity.emails, basics.email);
    add(identity.phones, basics.phone);
    add(identity.cities, basics.location.city);
    add(identity.regions, basics.location.region);
    add(identity.postalCodes, basics.location.postalCode);
    for (const link of basics.links) add(identity.links, link.url);
    for (const job of work) add(identity.employers, job.company);
    for (const school of education) add(identity.schools, school.institution);
  }
  const [alias] = await db.select({ email: userSettings.workdayAliasEmail }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
  add(identity.emails, alias?.email);
  const accounts = await db.select({ email: workdayAccounts.email }).from(workdayAccounts).where(eq(workdayAccounts.userId, userId));
  for (const account of accounts) add(identity.emails, account.email);
  return identity;
}

export interface Demo {
  on: boolean;
  /** Null while demo mode is off. */
  masker: Masker | null;
  /** A masked copy while demo mode is on; the value itself otherwise. */
  mask<T>(value: T): T;
}

export async function loadDemo(db: Db, userId: string): Promise<Demo> {
  const settings = await getDemoSettings(db, userId);
  if (!settings.on) return { on: false, masker: null, mask: (value) => value };
  const masker = createMasker(await loadDemoIdentity(db, userId), settings);
  return { on: true, masker, mask: (value) => masker.deep(value) };
}

/** The resume header as demo mode shows it: set outright, not by matching. */
export function demoBasics(basics: SourceResume["basics"], masker: Masker): SourceResume["basics"] {
  return {
    ...basics,
    fullName: DEMO.name,
    email: DEMO.email,
    ...(basics.phone ? { phone: DEMO.phone } : {}),
    location: { country: basics.location.country, city: DEMO.city, region: DEMO.region },
    links: basics.links.map((l) => ({ label: masker.text(l.label), url: demoLink(l.url) })),
    ...(basics.summary ? { summary: masker.text(basics.summary) } : {}),
  };
}

export function demoSource(source: SourceResume, masker: Masker): SourceResume {
  return { ...masker.deep(source), basics: demoBasics(source.basics, masker) };
}

/** A network contact as demo mode shows them: initials, the company kept, no email or profile link. */
export function demoContact<C extends { firstName: string; lastName: string; email: string | null; profileUrl: string | null; notes?: string | null }, A extends { message: string; subject: string | null; role: string }>(
  demo: Demo,
  contact: C,
  asks: A[] = [],
): { contact: C; asks: A[] } {
  if (!demo.masker) return { contact, asks };
  const masker = demo.masker.withPeople([contact]);
  return {
    contact: {
      ...masker.deep(contact),
      firstName: contactName(`${contact.firstName} ${contact.lastName}`),
      lastName: "",
      email: null,
      profileUrl: null,
      ...(contact.notes === undefined ? {} : { notes: null }),
    },
    asks: masker.deep(asks),
  };
}

/** An outreach draft as demo mode shows it: the recipient hidden, in the message too. */
export function demoOutreach<D extends { recruiterName: string; recruiterEmail: string | null; recruiterLinkedinUrl: string | null }>(demo: Demo, draft: D): D {
  if (!demo.masker) return draft;
  const [firstName = "", ...rest] = draft.recruiterName.trim().split(/\s+/);
  return {
    ...demo.masker.withPeople([{ firstName, lastName: rest.join(" ") }]).deep(draft),
    recruiterName: contactName(draft.recruiterName),
    recruiterEmail: draft.recruiterEmail ? "recruiter@example.com" : null,
    recruiterLinkedinUrl: draft.recruiterLinkedinUrl ? "https://example.com/in/recruiter" : null,
  };
}
