import { and, eq, ilike, or } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { jobPostings, jobSources } from "@/db/schema";
import { ghJobId, type EmbedBoard } from "../automation/greenhouse/embed";

const SLUG_RE = /^[a-z0-9_-]{1,100}$/i;

/**
 * The Greenhouse board ApplyOS already knows for this job, from the shared (public) company lists: the posting stored
 * under this URL, or the one with this gh_jid on the same site. Undefined when there is none; never throws.
 */
export async function loadBoardHint(db: Db, jobUrlNormalized: string): Promise<EmbedBoard | undefined> {
  if (!URL.canParse(jobUrlNormalized)) return undefined;
  const jobId = ghJobId(jobUrlNormalized);
  // Only a company page with a gh_jid asks for one.
  if (jobId === null) return undefined;
  const site = `https://${new URL(jobUrlNormalized).hostname}/%`;
  try {
    const rows = await db
      .select({ slug: jobSources.slug })
      .from(jobPostings)
      .innerJoin(jobSources, eq(jobSources.id, jobPostings.sourceId))
      .where(
        and(
          eq(jobSources.ats, "GREENHOUSE"),
          or(eq(jobPostings.urlNormalized, jobUrlNormalized), and(eq(jobPostings.externalId, jobId), ilike(jobPostings.url, site))),
        ),
      )
      .limit(2);
    const boards = new Set(rows.map((r) => r.slug).filter((s) => SLUG_RE.test(s)));
    const [board] = boards;
    // Two different boards claiming it: neither is trusted.
    return boards.size === 1 && board ? { board, eu: false } : undefined;
  } catch {
    return undefined;
  }
}
