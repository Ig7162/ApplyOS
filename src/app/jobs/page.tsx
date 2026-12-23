import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { z } from "zod";
import { db } from "@/db";
import { countContactsByCompany } from "@/db/contacts";
import { getFitProfile, getJobCriteria, listJobMatches, summarizeSources } from "@/db/jobs";
import { ensureWatchlistSeeded } from "@/db/watchlist";
import { getDailyRunCap, getRunsUsedToday } from "@/db/run-quota";
import { POOR_FIT_BELOW, scoreFit } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { buildSearchLinks } from "@/domain/job-search-links";
import { freshnessOf, FRESH_WINDOW_MS, postedLabel, STALE_AFTER_MS } from "@/domain/freshness";
import { MarkSeen } from "@/components/jobs/mark-seen";
import { AddCompanyForm, CriteriaForm } from "@/components/jobs/jobs-forms";
import { MatchList, type MatchItem } from "@/components/jobs/match-list";
import { RunCapForm } from "@/components/jobs/run-cap-form";
import { ReviewNavLink } from "@/components/review/review-nav-link";
import { verifySession } from "@/lib/session";
import { refreshJobsAction } from "./actions";

const small = "tap text-sm underline";

function ago(d: Date | null): string {
  if (!d) return "never";
  const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 1440)} days ago`;
}

const viewParams = z.object({
  tab: z.enum(["fresh", "all"]).catch("fresh"),
  stale: z.literal("1").optional().catch(undefined),
  sort: z.enum(["fit", "newest"]).catch("fit"),
  hide: z.literal("1").optional().catch(undefined),
});

const jobsHref = (sort: "fit" | "newest", hide: boolean, stale: boolean) => `/jobs?tab=all&sort=${sort}${hide ? "&hide=1" : ""}${stale ? "&stale=1" : ""}` as const;

/** How many matches are scored; the best or newest of them are shown. */
const SCORED_LIMIT = 500;
const SHOWN_LIMIT = 200;

async function JobsContent({ searchParams }: { searchParams: PageProps<"/jobs">["searchParams"] }) {
  const { userId } = await verifySession();
  const view = viewParams.parse(await searchParams);
  const sort = view.sort;
  const hide = view.hide === "1";
  const fresh = view.tab === "fresh";
  const showStale = view.stale === "1";
  const now = new Date();
  await ensureWatchlistSeeded(db, userId, now);
  const [criteria, summary, matches, profile, cap, used] = await Promise.all([
    getJobCriteria(db, userId),
    summarizeSources(db),
    fresh
      ? listJobMatches(db, userId, ["NEW", "SAVED", "QUEUED"], SCORED_LIMIT, { freshSince: new Date(now.getTime() - FRESH_WINDOW_MS), newestFirst: true })
      : listJobMatches(db, userId, undefined, SCORED_LIMIT, showStale ? {} : { freshSince: new Date(now.getTime() - STALE_AFTER_MS) }),
    getFitProfile(db, userId, now),
    getDailyRunCap(db, userId),
    getRunsUsedToday(db, userId, now),
  ]);
  const scored = matches.map((m) => {
    const signals = jobSignalsSchema.safeParse(m.signals);
    return { match: m, fit: scoreFit({ ...m, signals: signals.success ? signals.data : null }, criteria, profile) };
  });
  const visible = hide ? scored.filter((x) => x.fit.score >= POOR_FIT_BELOW) : scored;
  const hidden = scored.length - visible.length;
  const known = await countContactsByCompany(db, userId, matches.map((m) => m.company));
  const posted = (m: (typeof matches)[number]) => freshnessOf(m, now).at.getTime();
  const items: MatchItem[] = [...(fresh ? scored : visible)]
    .sort((a, b) =>
      fresh || sort === "newest"
        ? posted(b.match) - posted(a.match)
        : b.fit.score - a.fit.score || posted(b.match) - posted(a.match),
    )
    .slice(0, SHOWN_LIMIT)
    .map(({ match: m, fit }) => ({
      id: m.matchId,
      title: m.title,
      company: m.company,
      known: known.get(m.company) ?? 0,
      location: m.location,
      url: m.url,
      score: fit.score,
      reasons: fit.reasons,
      isNew: m.seenAt === null && m.status === "NEW",
      autoQueued: m.autoQueuedAt !== null,
      queued: m.status === "QUEUED",
      meta: [
        m.status === "SAVED" ? "Saved" : "",
        m.minYears === null ? (m.ats === "WORKDAY" ? "experience not checked" : "no experience requirement found") : `asks ${m.minYears}+ years`,
        postedLabel(freshnessOf(m, now), now),
      ].filter(Boolean).join(" · "),
    }));
  const links = buildSearchLinks(criteria);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Jobs</h1>
        <nav className="flex flex-wrap gap-x-4">
          <ReviewNavLink />
          <Link href="/jobs/watchlist" className={small}>Watchlist &amp; alerts</Link>
          <Link href="/applications" className={small}>Applications</Link>
          <Link href="/dashboard" className={small}>Dashboard</Link>
        </nav>
      </header>

      <CriteriaForm criteria={criteria} />

      <section className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-medium">Companies</h2>
          <form action={refreshJobsAction}>
            <button type="submit" className={small}>Refresh now</button>
          </form>
        </div>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          Watching {summary.enabled} of {summary.total} company job lists ({summary.openJobs.toLocaleString()} open roles). Last checked {ago(summary.lastSyncedAt)}
          {summary.failing > 0 ? `. ${summary.failing} could not be read and are skipped until they work.` : "."}
        </p>
        <AddCompanyForm />
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
        <h2 className="text-lg font-medium">LinkedIn and Indeed</h2>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          ApplyOS does not read these sites (they ban accounts that automate them). Open a search in your own browser, find a role, open its Apply button, and paste the company&apos;s application page link under
          {" "}<Link href="/applications" className="underline">Applications</Link>.
        </p>
        <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          {links.map((l) => (
            <li key={`${l.site}-${l.label}`}>
              <a href={l.url} target="_blank" rel="noopener noreferrer" className="tap break-all underline">{l.site}: {l.label}</a>
            </li>
          ))}
        </ul>
      </section>

      <RunCapForm cap={cap} used={used} />

      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-4 text-sm">
          <Link href="/jobs?tab=fresh" className={fresh ? "tap font-semibold" : "tap underline"}>Fresh (last 24h)</Link>
          <Link href="/jobs?tab=all" className={fresh ? "tap underline" : "tap font-semibold"}>All matches</Link>
        </div>
        {fresh ? null : (
          <div className="flex flex-wrap items-center gap-4 text-sm">
            <span>Sort:</span>
            <Link href={jobsHref("fit", hide, showStale)} className={sort === "fit" ? "tap font-semibold" : "tap underline"}>Best fit</Link>
            <Link href={jobsHref("newest", hide, showStale)} className={sort === "newest" ? "tap font-semibold" : "tap underline"}>Newest</Link>
            <Link href={jobsHref(sort, !hide, showStale)} className="tap underline">
              {hide ? `Show poor fits (${hidden} hidden)` : `Hide poor fits (<${POOR_FIT_BELOW})`}
            </Link>
            <Link href={jobsHref(sort, hide, !showStale)} className="tap underline">
              {showStale ? "Hide jobs older than 30 days" : "Show jobs older than 30 days"}
            </Link>
          </div>
        )}
        <MarkSeen ids={items.filter((i) => i.isNew).map((i) => i.id)} />
        <MatchList items={items} />
      </section>
    </main>
  );
}

export default function JobsPage({ searchParams }: PageProps<"/jobs">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <JobsContent searchParams={searchParams} />
    </Suspense>
  );
}
