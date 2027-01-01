import { Suspense } from "react";
import { flagsByUrl } from "@/db/posting-flags";
import { listSearches, MAX_SEARCHES } from "@/db/job-searches";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { LinkTabs } from "@/components/ui/link-tabs";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass, pillClass } from "@/components/ui/page";
import { placeTags } from "@/domain/job-tags";
import { JOB_VIEWS, jobView, type JobView } from "@/domain/job-view";
import { startupTag } from "@/domain/startups";
import { z } from "zod";
import { db } from "@/db";
import { getTheirStackStatus } from "@/db/theirstack";
import { githubListName } from "@/domain/github-lists";
import { theirStackLine } from "@/domain/theirstack";
import { estimateForMatches } from "@/db/closing-soon";
import { listApplications } from "@/db/applications";
import { countContactsByCompany } from "@/db/contacts";
import { loadDemo } from "@/db/demo-mode";
import { DemoNote } from "@/components/demo/demo-note";
import { getOvernightSettings } from "@/db/overnight";
import { getCompanyHistories } from "@/db/outcomes";
import { companyKey } from "@/domain/company-match";
import { estimateSpeed, movesFastTag } from "@/domain/fast-loop";
import { normalizeJobUrl } from "@/domain/job-url";
import { getFitProfile, listJobMatches, summarizeSources } from "@/db/jobs";
import { ensureWatchlistSeeded } from "@/db/watchlist";
import { getDailyRunCap, getRunsUsedToday } from "@/db/run-quota";
import { POOR_FIT_BELOW, bestScoreFit, foundBy } from "@/domain/job-match";
import { jobSignalsSchema } from "@/domain/job-signals";
import { buildSearchLinks } from "@/domain/job-search-links";
import { siteVerdict } from "@/domain/site-readiness";
import { listSiteOutcomes } from "@/db/site-readiness";
import { DEFAULT_JOB_CRITERIA } from "@/db/types";
import { freshnessOf, FRESH_WINDOW_MS, postedLabel, relativeTime, STALE_AFTER_MS } from "@/domain/freshness";
import { listCompanyApplications } from "@/db/company-cap";
import { appliedBefore } from "@/domain/company-cap";
import { MarkSeen } from "@/components/jobs/mark-seen";
import { TopGapLink } from "@/components/skills/top-gap-link";
import { AddCompanyForm, CriteriaForm, DeleteSearchForm } from "@/components/jobs/jobs-forms";
import { MatchList, type MatchItem } from "@/components/jobs/match-list";
import { RunCapForm } from "@/components/jobs/run-cap-form";
import { env } from "@/lib/env";
import { verifySession } from "@/lib/session";
import { refreshJobsAction } from "./actions";

function ago(d: Date | null): string {
  if (!d) return "never";
  const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 1440)} days ago`;
}

type View = JobView;
const VIEW_LABEL: Readonly<Record<View, string>> = { fresh: "Fresh", all: "All", startups: "Startups", saved: "Saved" };

const viewParams = z.object({
  // Checked by jobView: with no choice the tab depends on what is fresh.
  tab: z.unknown().optional(),
  stale: z.literal("1").optional().catch(undefined),
  sort: z.enum(["fit", "newest"]).catch("fit"),
  hide: z.literal("1").optional().catch(undefined),
  fast: z.literal("1").optional().catch(undefined),
  /** The saved search open under Search settings: its id, or "new". */
  search: z.union([z.literal("new"), z.string().uuid()]).optional().catch(undefined),
  /** One job, as the search box links to it. */
  match: z.string().uuid().optional().catch(undefined),
});

const jobsHref = (tab: View, sort: "fit" | "newest", hide: boolean, stale: boolean, fast: boolean) =>
  `/jobs?tab=${tab}&sort=${sort}${hide ? "&hide=1" : ""}${stale ? "&stale=1" : ""}${fast ? "&fast=1" : ""}` as const;

/** How many matches are scored; the best or newest of them are shown. */
const SCORED_LIMIT = 500;
const SHOWN_LIMIT = 200;

const EMPTY: Readonly<Record<View, string>> = {
  fresh: "Nothing new in the last 24 hours. Try All, or check the company lists again.",
  all: "Company lists are read on a schedule. Check again now, or loosen your search under Search settings.",
  startups: "No open startup roles match your search yet.",
  saved: "Roles you save are kept here.",
};

async function JobsContent({ searchParams }: { searchParams: PageProps<"/jobs">["searchParams"] }) {
  const { userId } = await verifySession();
  const view = viewParams.parse(await searchParams);
  const { sort } = view;
  const hide = view.hide === "1";
  const showStale = view.stale === "1";
  const fastOnly = view.fast === "1";
  const now = new Date();
  await ensureWatchlistSeeded(db, userId, now);
  const recent = showStale ? {} : { freshSince: new Date(now.getTime() - STALE_AFTER_MS) };
  const [searches, summary, lists, profile, cap, used] = await Promise.all([
    listSearches(db, userId),
    summarizeSources(db),
    // All four views are read so that each tab can show its count.
    Promise.all([
      listJobMatches(db, userId, ["NEW", "SAVED", "QUEUED"], SCORED_LIMIT, { freshSince: new Date(now.getTime() - FRESH_WINDOW_MS), newestFirst: true }),
      listJobMatches(db, userId, undefined, SCORED_LIMIT, recent),
      listJobMatches(db, userId, undefined, SCORED_LIMIT, { ...recent, startupOnly: true }),
      listJobMatches(db, userId, ["SAVED"], SCORED_LIMIT),
    ]),
    getFitProfile(db, userId, now),
    getDailyRunCap(db, userId),
    getRunsUsedToday(db, userId, now),
  ]);
  const all = searches.length > 0 ? searches.map((x) => x.criteria) : [DEFAULT_JOB_CRITERIA];
  // The one being edited: "new", a chosen one, else the first.
  const editing = view.search === "new" && searches.length > 0 && searches.length < MAX_SEARCHES ? null : (searches.find((x) => x.id === view.search) ?? searches[0] ?? null);
  const adding = view.search === "new" && editing === null && searches.length > 0;
  const criteria = editing?.criteria ?? all[0]!;
  const byView: Record<View, (typeof lists)[number]> = { fresh: lists[0], all: lists[1], startups: lists[2], saved: lists[3] };
  const one = view.match ? await listJobMatches(db, userId, ["NEW", "SAVED", "QUEUED"], 1, { matchId: view.match }) : null;
  const tab = one ? "all" : jobView(view.tab, byView.fresh.length);
  const fresh = tab === "fresh";
  const matches = one ?? byView[tab];
  const scored = matches.map((m) => {
    const signals = jobSignalsSchema.safeParse(m.signals);
    return { match: m, fit: bestScoreFit({ ...m, signals: signals.success ? signals.data : null }, all, profile) };
  });
  const visible = hide ? scored.filter((x) => x.fit.score >= POOR_FIT_BELOW) : scored;
  const histories = await getCompanyHistories(db, userId);
  const speedOf = (m: (typeof matches)[number]) => estimateSpeed(histories.get(companyKey(m.company)), m.startup);
  const hidden = scored.length - visible.length;
  const known = await countContactsByCompany(db, userId, matches.map((m) => m.company));
  const [overnight, applied] = await Promise.all([getOvernightSettings(db, userId), listApplications(db, userId)]);
  const held = new Set(applied.filter((a) => a.status === "QUEUED" && a.overnightHold).map((a) => a.jobUrl));
  const isHeld = (url: string) => {
    const job = normalizeJobUrl(url);
    return job.ok && held.has(job.url);
  };
  const posted = (m: (typeof matches)[number]) => freshnessOf(m, now).at.getTime();
  const closing = await estimateForMatches(db, userId, scored.map((x) => x.match.matchId), now);
  // "Fast loop" keeps only companies that move fast, those known from the user's own history first.
  const readiness = await listSiteOutcomes(db, userId, now);
  const notReady = (url: string) => {
    const v = siteVerdict(url, readiness, now);
    return v.verdict === "not_ready" ? v.reason : null;
  };
  const mine = await listCompanyApplications(db, userId);
  const own = new Map(applied.map((a) => [a.jobUrl, a.id]));
  const ownId = (url: string) => {
    const job = normalizeJobUrl(url);
    return own.get(job.ok ? job.url : url) ?? null;
  };
  const demo = await loadDemo(db, userId);
  // Matches carry the posting's link, not its normalized form.
  const norm = (url: string) => {
    const job = normalizeJobUrl(url);
    return job.ok ? job.url : url;
  };
  const found = await flagsByUrl(db, scored.map((x) => norm(x.match.url)), now);
  const flags = new Map(scored.map((x) => [x.match.url, found.get(norm(x.match.url))]));
  const byHistory = (m: (typeof matches)[number]) => Number(speedOf(m).basis === "your history");
  const items: MatchItem[] = [...(fresh ? scored : visible)]
    .filter((x) => !fastOnly || speedOf(x.match).speed === "fast")
    .sort((a, b) =>
      (fastOnly ? byHistory(b.match) - byHistory(a.match) : 0) ||
      (fresh || sort === "newest"
        ? posted(b.match) - posted(a.match)
        : b.fit.score - a.fit.score || posted(b.match) - posted(a.match)),
    )
    .slice(0, SHOWN_LIMIT)
    .map(({ match: m, fit }) => ({
      id: m.matchId,
      title: m.title,
      company: m.company,
      known: known.get(m.company) ?? 0,
      flags: flags.get(m.url) ?? null,
      foundBy: searches.length > 1 ? demo.mask(foundBy(m, searches, now)) : [],
      before: appliedBefore(mine, m.company, ownId(m.url), (at) => relativeTime(at, now)),
      location: m.location,
      url: m.url,
      score: fit.score,
      reasons: fit.reasons,
      startup: m.startup ? startupTag(m.startup) : null,
      simplify: m.source === "simplify",
      lists: m.lists.map(githubListName),
      theirStack: m.theirStack,
      places: placeTags(m),
      isNew: m.seenAt === null && m.status === "NEW",
      autoQueued: m.autoQueuedAt !== null,
      firstHour: m.firstHourQueuedAt !== null,
      closingSoon: closing.get(m.matchId)?.label === "Closing soon" ? (closing.get(m.matchId)?.reason ?? null) : null,
      queued: m.status === "QUEUED",
      notReady: m.status === "QUEUED" ? null : notReady(m.url),
      movesFast: movesFastTag(speedOf(m)),
      tonight: m.status === "QUEUED" && isHeld(m.url),
      saved: m.status === "SAVED",
      posted: postedLabel(freshnessOf(m, now), now),
      experience: m.minYears === null ? (m.ats === "WORKDAY" || m.ats === "SIMPLIFY" || m.ats === "GITHUB" ? "experience not checked" : "no experience requirement found") : `asks ${m.minYears}+ years`,
    }));
  const theirStack = await getTheirStackStatus(db, now, env.THEIRSTACK_DAILY_CAP);
  // Search links are built from preferred cities, which may be the user's own.
  const links = demo.mask(buildSearchLinks(criteria));
  const subtitle = searches.length > 1 ? `${searches.length} searches: ${demo.mask(searches.map((x) => x.name).join(", "))}` : [
    criteria.titleKeywords.slice(0, 3).join(", "),
    [...criteria.states, ...(criteria.includeRemote ? ["remote"] : [])].join(", "),
    `skips more than ${criteria.maxYears} ${criteria.maxYears === 1 ? "year" : "years"}`,
  ].filter(Boolean).join(" · ");
  const filterCount = Number(sort === "newest") + Number(hide) + Number(showStale);
  const refresh = (
    <form action={refreshJobsAction}>
      <button type="submit" className={buttonClass("secondary")}>Check company lists now</button>
    </form>
  );
  const emptyText = fastOnly
    ? "No fast-moving companies in this view yet. Record replies and offers on Applications."
    : tab === "startups" && !env.STARTUP_DISCOVERY_ENABLED
      ? "Startup search is off on this server, so no new startups are being found."
      : EMPTY[tab];
  const filters = (
    <>
      <Link href={jobsHref(tab, sort, hide, showStale, !fastOnly)} title="Companies that tend to move fast (your results, or a small-team guess)" aria-current={fastOnly} className={pillClass}>Fast loop</Link>
      {fresh ? null : (
        <details className="open:basis-full">
          <summary className="inline-flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-full px-3 text-[0.8125rem] font-medium text-link [&::-webkit-details-marker]:hidden">
            Filters{filterCount > 0 ? <span className="font-mono text-xs">{filterCount}</span> : null}
            <span aria-hidden className="text-xs">▾</span>
          </summary>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted">Sort:</span>
            <Link href={jobsHref(tab, "fit", hide, showStale, fastOnly)} aria-current={sort === "fit"} className={pillClass}>Best fit</Link>
            <Link href={jobsHref(tab, "newest", hide, showStale, fastOnly)} aria-current={sort === "newest"} className={pillClass}>Newest</Link>
            <Link href={jobsHref(tab, sort, !hide, showStale, fastOnly)} className="tap text-sm text-link underline">
              {hide ? `Show poor fits (${hidden} hidden)` : `Hide poor fits (<${POOR_FIT_BELOW})`}
            </Link>
            {tab === "saved" ? null : (
              <Link href={jobsHref(tab, sort, hide, !showStale, fastOnly)} className="tap text-sm text-link underline">
                {showStale ? "Hide jobs older than 30 days" : "Show jobs older than 30 days"}
              </Link>
            )}
          </div>
        </details>
      )}
    </>
  );
  const part = "flex flex-col gap-3 border-t border-line px-4 py-4";
  const partTitle = "font-sans text-sm font-semibold";

  return (
    <main className={pageClass}>
      <PageHeader
        title="Jobs"
        subtitle={subtitle}
        actions={<Link href="/jobs/watchlist" className={buttonClass("secondary")}>Watchlist &amp; alerts</Link>}
      />
      <TopGapLink userId={userId} />

      <details open={view.search !== undefined} className="rounded-xl border border-line bg-card">
        <summary className="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-3 px-4 py-2">
          <span className="text-sm font-semibold">Search settings</span>
          <span className="text-[0.8125rem] text-muted">{summary.enabled} company lists · {used} of {cap} runs used today</span>
        </summary>
        <div className={part}>
          <h2 className={partTitle}>What to look for</h2>
          {demo.on ? <DemoNote>your saved search is hidden. Turn demo mode off to edit it.</DemoNote> : (
            <>
              {searches.length > 0 ? (
                <nav aria-label="Saved searches" className="flex flex-wrap gap-1.5">
                  {searches.map((x) => (
                    <Link key={x.id} href={`/jobs?search=${x.id}`} scroll={false} aria-current={editing?.id === x.id ? "true" : undefined} className={pillClass}>{x.name}</Link>
                  ))}
                  {searches.length < MAX_SEARCHES ? <Link href="/jobs?search=new" scroll={false} aria-current={adding ? "true" : undefined} className={pillClass}>+ New search</Link> : null}
                </nav>
              ) : null}
              <CriteriaForm key={editing?.id ?? (adding ? "new" : "first")} criteria={criteria} id={editing?.id} name={editing?.name ?? (adding ? "" : "My search")} />
              {editing && searches.length > 1 ? <DeleteSearchForm id={editing.id} name={editing.name} /> : null}
            </>
          )}
        </div>
        <div className={part}>
          <h2 className={partTitle}>Companies</h2>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-muted">
              Watching {summary.enabled} of {summary.total} company job lists ({summary.openJobs.toLocaleString()} open roles). Last checked {ago(summary.lastSyncedAt)}
              {summary.failing > 0 ? `. ${summary.failing} could not be read and are skipped until they work.` : "."}
            </p>
            {refresh}
          </div>
          <AddCompanyForm />
        </div>
        <div className={part}>
          <h2 className={partTitle}>Daily limit</h2>
          <RunCapForm cap={cap} used={used} />
        </div>
        <div className={part}>
          <h2 className={partTitle}>TheirStack</h2>
          <p className="text-sm text-muted">{theirStackLine(theirStack)}</p>
        </div>
        <div className={part}>
          <h2 className={partTitle}>LinkedIn and Indeed</h2>
          <p className="text-sm text-muted">
            ApplyOS does not read LinkedIn or Indeed (they ban accounts that automate them). Open a search in your own browser, find a role, open its Apply button, and paste the company&apos;s application page link under
            {" "}<Link href="/applications" className="text-link underline">Applications</Link>.
          </p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {links.map((l) => (
              <li key={`${l.site}-${l.label}`}>
                <a href={l.url} target="_blank" rel="noopener noreferrer" className="tap break-all text-link underline">{l.site}: {l.label}</a>
              </li>
            ))}
          </ul>
        </div>
      </details>

      <LinkTabs
        label="Job views"
        active={tab}
        extra={filters}
        tabs={JOB_VIEWS.map((v) => ({
          id: v,
          label: VIEW_LABEL[v],
          href: jobsHref(v, sort, hide, showStale, fastOnly),
          count: byView[v].length >= SCORED_LIMIT ? `${SCORED_LIMIT}+` : byView[v].length,
        }))}
      >
        {one ? (
          <p className="text-sm text-muted">
            {one.length > 0 ? "Showing one job." : "That job is no longer listed."} <Link href="/jobs?tab=all" className="tap text-link underline">Show all</Link>
          </p>
        ) : null}
        {fastOnly ? <p className="text-sm text-muted">Fast loop: from your results, or a small-team guess.</p> : null}
        <h2 className="sr-only">{VIEW_LABEL[tab]}</h2>
        <MarkSeen ids={items.filter((i) => i.isNew).map((i) => i.id)} />
        <MatchList
          key={tab}
          items={items}
          empty={emptyText}
          emptyAction={fastOnly || tab === "saved" ? null : refresh}
          overnight={overnight.enabled}
        />
      </LinkTabs>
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
