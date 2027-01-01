/** The names watched companies are shown by. Reads only the shared job lists and the public startup list. */
import { and, inArray, isNotNull, like, or } from "drizzle-orm";
import type { Db } from "@/db/application-transitions";
import { jobPostings, jobSources, startupCompanies, type JobSourceAts } from "@/db/schema";
import { tidySlug } from "@/domain/company-name";

export interface NamedWatch {
  readonly id: string;
  readonly ats: JobSourceAts;
  readonly token: string;
  readonly name: string;
}

const BOARD_URLS: Partial<Record<JobSourceAts, readonly string[]>> = {
  GREENHOUSE: ["https://boards.greenhouse.io/", "https://job-boards.greenhouse.io/", "https://job-boards.eu.greenhouse.io/"],
  LEVER: ["https://jobs.lever.co/", "https://jobs.eu.lever.co/"],
  ASHBY: ["https://jobs.ashbyhq.com/"],
};

const key = (ats: string, token: string) => `${ats}:${token}`;

/** id -> name: the stored name, the source's label, the startup list, a posting's company, else the tidied slug. */
export async function watchNames(db: Db, rows: readonly NamedWatch[]): Promise<Map<string, string>> {
  const unnamed = rows.filter((r) => r.name === r.token);
  const known = new Map<string, string>();
  const add = (ats: string | null, token: string | null, name: string | null) => {
    if (ats && token && name && name !== token && !known.has(key(ats, token))) known.set(key(ats, token), name);
  };
  if (unnamed.length > 0) {
    const tokens = unnamed.map((r) => r.token);
    const labels = await db.select({ ats: jobSources.ats, slug: jobSources.slug, label: jobSources.label }).from(jobSources).where(inArray(jobSources.slug, tokens));
    for (const s of labels) add(s.ats, s.slug, s.label);
    const startups = await db
      .select({ ats: startupCompanies.boardAts, token: startupCompanies.boardToken, name: startupCompanies.name })
      .from(startupCompanies)
      .where(inArray(startupCompanies.boardToken, tokens));
    for (const s of startups) add(s.ats, s.token, s.name);

    // A list of many companies (SimplifyJobs) names the company beside a link to its board.
    const boards = unnamed
      .filter((r) => !known.has(key(r.ats, r.token)))
      .flatMap((r) => (BOARD_URLS[r.ats] ?? []).map((base) => ({ row: r, prefix: `${base}${r.token}/` })));
    if (boards.length > 0) {
      const found = await db
        .select({ url: jobPostings.urlNormalized, company: jobPostings.company })
        .from(jobPostings)
        .where(and(isNotNull(jobPostings.company), or(...boards.map((b) => like(jobPostings.urlNormalized, `${b.prefix.replace(/[\\%_]/g, "\\$&")}%`)))));
      for (const p of found) {
        const board = boards.find((b) => p.url.startsWith(b.prefix));
        if (board) add(board.row.ats, board.row.token, p.company);
      }
    }
  }
  return new Map(rows.map((r) => [r.id, r.name !== r.token ? r.name : (known.get(key(r.ats, r.token)) ?? tidySlug(r.token))]));
}
