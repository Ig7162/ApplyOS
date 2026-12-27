/** Web side of the hiring-manager finder: ownership, rate limits, what to show. */
import type { Db } from "@/db/application-transitions";
import { contactsAtCompany } from "@/db/contacts";
import { getHiringSubject } from "@/db/hiring-manager";
import { linkedinSearchUrl, type NoteRequest, type Person } from "@/domain/hiring-manager";
import type { BriefRedis } from "./company-brief-store";
import { consumeGenerationQuota, type CounterRedis } from "./generation-quota";
import { readFind, readNote, writeFind, writeNote, type NoteState } from "./hiring-manager-store";

export const HIRING_PER_HOUR = 20;

export interface HiringView {
  state: "NONE" | "QUEUED" | "FAILED" | "DONE";
  code?: string;
  people: Person[];
  note: NoteState | null;
  company: string;
  /** People the user already knows there, by first name, best first. */
  known: string[];
  searchUrl: string;
}

/** Null when the application is not this user's. */
export async function getHiringView(db: Db, redis: BriefRedis, userId: string, applicationId: string): Promise<HiringView | null> {
  const subject = await getHiringSubject(db, userId, applicationId);
  if (!subject) return null;
  const found = await readFind(redis, userId, applicationId);
  const known = await contactsAtCompany(db, userId, subject.company);
  return {
    state: found?.state ?? "NONE",
    ...(found?.state === "FAILED" ? { code: found.code } : {}),
    people: found?.state === "DONE" ? found.people : [],
    note: await readNote(redis, userId, applicationId),
    company: subject.company,
    known: known.slice(0, 3).map((c) => c.firstName),
    searchUrl: linkedinSearchUrl(subject.company, subject.role),
  };
}

type Deps = { db: Db; redis: BriefRedis & CounterRedis };

export async function requestFind(
  d: Deps & { enqueue: (userId: string, applicationId: string) => Promise<unknown> },
  userId: string,
  applicationId: string,
): Promise<HiringView | null> {
  const view = await getHiringView(d.db, d.redis, userId, applicationId);
  if (!view || view.state === "QUEUED") return view;
  if (!(await consumeGenerationQuota(d.redis, `hiring:${userId}`, HIRING_PER_HOUR)).allowed) {
    return { ...view, state: "FAILED", code: "TOO_MANY_THIS_HOUR" };
  }
  await writeFind(d.redis, userId, applicationId, { state: "QUEUED" });
  await d.enqueue(userId, applicationId);
  return { ...view, state: "QUEUED" };
}

export async function requestNote(
  d: Deps & { enqueue: (userId: string, applicationId: string, request: NoteRequest) => Promise<unknown> },
  userId: string,
  applicationId: string,
  request: NoteRequest,
): Promise<HiringView | null> {
  const view = await getHiringView(d.db, d.redis, userId, applicationId);
  // Only someone the finder verified can be written to from here.
  if (!view || view.note === "QUEUED" || !view.people.some((p) => p.name === request.name)) return view;
  if (!(await consumeGenerationQuota(d.redis, `hiring-note:${userId}`, HIRING_PER_HOUR)).allowed) return { ...view, note: "FAILED" };
  await writeNote(d.redis, userId, applicationId, "QUEUED");
  await d.enqueue(userId, applicationId, request);
  return { ...view, note: "QUEUED" };
}
