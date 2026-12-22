import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { db } from "@/db";
import { getJobCriteria, listJobMatches, summarizeSources } from "@/db/jobs";
import { buildSearchLinks } from "@/domain/job-search-links";
import { AddCompanyForm, CriteriaForm } from "@/components/jobs/jobs-forms";
import { verifySession } from "@/lib/session";
import { jobMatchesAction, refreshJobsAction } from "./actions";

const small = "text-sm underline";

function ago(d: Date | null): string {
  if (!d) return "never";
  const mins = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000));
  if (mins < 60) return `${mins} min ago`;
  if (mins < 48 * 60) return `${Math.round(mins / 60)} h ago`;
  return `${Math.round(mins / 1440)} days ago`;
}

async function JobsContent() {
  const { userId } = await verifySession();
  const [criteria, summary, matches] = await Promise.all([
    getJobCriteria(db, userId),
    summarizeSources(db),
    listJobMatches(db, userId),
  ]);
  const links = buildSearchLinks(criteria);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Jobs</h1>
        <nav className="flex gap-4">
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
              <a href={l.url} target="_blank" rel="noopener noreferrer" className="underline">{l.site}: {l.label}</a>
            </li>
          ))}
        </ul>
      </section>

      <form action={jobMatchesAction} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-medium">Matches ({matches.length})</h2>
          {matches.length > 0 ? (
            <div className="flex items-center gap-3">
              <button type="submit" name="intent" value="queue" className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white dark:bg-zinc-50 dark:text-black">Queue selected</button>
              <button type="submit" name="intent" value="save" className={small}>Save</button>
              <button type="submit" name="intent" value="dismiss" className={`${small} text-red-600`}>Dismiss</button>
            </div>
          ) : null}
        </div>
        {matches.length === 0 ? (
          <p className="text-sm text-zinc-600 dark:text-zinc-400">
            No matches yet. The worker reads the company lists on a schedule; press “Refresh now” to run it right away, or loosen your search.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
            {matches.map((m) => (
              <li key={m.matchId} className="flex items-start gap-3 p-4">
                <input type="checkbox" name="ids" value={m.matchId} aria-label={`Select ${m.title} at ${m.company}`} className="mt-1" />
                <div className="flex min-w-0 flex-col gap-0.5">
                  <a href={m.url} target="_blank" rel="noopener noreferrer" className="font-medium underline">{m.title}</a>
                  <span className="text-sm text-zinc-600 dark:text-zinc-400">{m.company}{m.location ? ` · ${m.location}` : ""}</span>
                  <span className="text-xs text-zinc-500">
                    {m.status === "SAVED" ? "Saved · " : ""}
                    {m.minYears === null ? (m.ats === "WORKDAY" ? "experience not checked" : "no experience requirement found") : `asks ${m.minYears}+ years`}
                    {m.postedAt ? ` · posted ${ago(m.postedAt)}` : ""}
                  </span>
                </div>
                <span className="ml-auto rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-medium dark:bg-zinc-800">{m.score}</span>
              </li>
            ))}
          </ul>
        )}
      </form>
    </main>
  );
}

export default function JobsPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <JobsContent />
    </Suspense>
  );
}
