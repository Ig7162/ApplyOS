/**
 * What "I have 10 minutes" chooses from (domain/sprint.ts), read from the user's own rows. `userId` must come from
 * verifySession(). Names are masked in demo mode.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { estimateByUrl } from "@/db/closing-soon";
import { loadDemo } from "@/db/demo-mode";
import { listPrepared } from "@/db/prepared";
import { cardId, loadDeck } from "@/db/question-deck";
import { getReviewQueue } from "@/db/review-queue";
import { applications } from "@/db/schema";
import { preparedEnding, type Ending } from "@/domain/ending";
import type { SprintSources } from "@/domain/sprint";
import { shelfOf, waitingEnding } from "@/domain/turn";
import type { EeoKeyring } from "@/lib/eeo-crypto";

export async function loadSprintSources(db: Db, userId: string, keyring: EeoKeyring | null, now = new Date()): Promise<SprintSources> {
  const [{ deck }, queue, prepared, demo] = await Promise.all([
    loadDeck(db, userId, keyring, now), getReviewQueue(db, userId), listPrepared(db, userId, undefined, now), loadDemo(db, userId),
  ]);
  const jobs: Array<{ id: string; company: string; role: string; ending: Ending | null; since: Date | null }> = [
    ...queue.awaiting.map((a) => ({ id: a.id, company: a.company, role: a.role, ending: waitingEnding(a), since: a.waitingSince })),
    // A form with a Submit press on record is never offered again here.
    ...prepared
      .filter((p) => !p.sent && shelfOf({ ...p, ending: preparedEnding(p).ending }) === "waiting")
      .map((p) => ({ id: p.id, company: p.company, role: p.role, ending: preparedEnding(p).ending, since: p.preparedAt })),
  ];
  const urls = jobs.length === 0 ? [] : await db
    .select({ id: applications.id, key: applications.jobUrlNormalized })
    .from(applications)
    .where(and(eq(applications.userId, userId), inArray(applications.id, jobs.map((j) => j.id))));
  const estimates = await estimateByUrl(db, urls.map((u) => u.key), now);
  const keyOf = new Map(urls.map((u) => [u.id, u.key]));

  const out: SprintSources = {
    cards: deck.cards.filter((c) => c.type !== "form").map((c) => ({ id: cardId(c.key), finishes: c.finishes, jobs: c.jobs })),
    ready: [],
    closing: [],
  };
  for (const j of jobs) {
    const estimate = estimates.get(keyOf.get(j.id) ?? "");
    if (estimate?.label === "Posting closed") continue;
    const job = {
      applicationId: j.id, ...demo.mask({ company: j.company, role: j.role }),
      closingSoon: estimate?.label === "Closing soon", urgency: estimate?.urgency ?? null, since: j.since?.getTime() ?? 0,
    };
    if (j.ending === "READY") out.ready.push(job);
    else if (job.closingSoon && j.ending !== null && j.ending !== "CANT") out.closing.push({ ...job, ending: j.ending });
  }
  return out;
}
