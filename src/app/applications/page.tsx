import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { db } from "@/db";
import { countContactsByCompany } from "@/db/contacts";
import { KnownLink } from "@/components/network/known-link";
import { listApplications } from "@/db/applications";
import { listReportCounts } from "@/db/run-reports";
import { listSubmissions } from "@/db/submissions";
import { listAutoTailored } from "@/db/tailored-resumes";
import { PreparedActions } from "@/components/review/prepared-list";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { dailyCapMessage, getDailyRunCap } from "@/db/run-quota";
import { ReviewNavLink } from "@/components/review/review-nav-link";
import { formatReportCounts } from "@/domain/fill-report";
import { AddApplicationForm } from "@/components/applications/add-application-form";
import { verifySession } from "@/lib/session";
import { cancelApplicationAction, retryApplicationAction } from "./actions";

const small = "text-sm underline";

function IdForm({ id, action, children, danger }: { id: string; action: (f: FormData) => Promise<void>; children: string; danger?: boolean }) {
  return (
    <form action={action}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" className={`${small} ${danger ? "text-red-600" : ""}`}>{children}</button>
    </form>
  );
}

async function ApplicationsContent({ searchParams }: { searchParams: PageProps<"/applications">["searchParams"] }) {
  const { userId } = await verifySession();
  const capHit = (await searchParams).limit !== undefined;
  const cap = capHit ? await getDailyRunCap(db, userId) : 0;
  const rows = await listApplications(db, userId);
  const reports = await listReportCounts(db, userId, rows.map((r) => r.id));
  const submitted = await listSubmissions(db, userId, rows.map((r) => r.id));
  const autoTailored = await listAutoTailored(db, userId, rows.map((r) => r.id));
  const known = await countContactsByCompany(db, userId, rows.map((r) => r.company));
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Applications</h1>
        <nav className="flex gap-4">
          <ReviewNavLink />
          <Link href="/dashboard" className="text-sm underline">Dashboard</Link>
        </nav>
      </header>
      {capHit ? <p role="alert" className="text-sm text-red-600">{dailyCapMessage(cap)}</p> : null}
      <AddApplicationForm />
      {rows.length === 0 ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">Nothing queued yet.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-zinc-200 rounded-lg border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
          {rows.map((r) => {
            const counts = reports.get(r.id);
            const submission = submitted.get(r.id);
            const resumeId = autoTailored.get(r.id);
            return (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
              <div className="flex min-w-0 flex-col">
                <span className="font-medium">{r.role} at {r.company}</span>
                <a href={r.jobUrl} target="_blank" rel="noopener noreferrer" className="truncate text-xs text-zinc-500 underline">{r.jobUrl}</a>
                {known.has(r.company) ? <KnownLink count={known.get(r.company)!} company={r.company} role={r.role} /> : null}
              </div>
              <div className="flex items-center gap-4">
                {counts ? (
                  <Link href={`/applications/${r.id}/live`} className={`text-xs underline ${counts.needsYou > 0 ? "text-red-600" : "text-zinc-500"}`}>
                    {formatReportCounts(counts)}
                  </Link>
                ) : null}
                <span className="rounded-full bg-zinc-100 px-2.5 py-0.5 text-xs font-medium dark:bg-zinc-800">
                  {r.failureCode === "PREPARED" && r.status === "FAILED" ? (
                    "Prepared — ready for you"
                  ) : (
                    <>
                      {r.status === "AWAITING_HUMAN" ? "NEEDS YOU" : r.status}
                      {r.status === "FAILED" && r.failureCode ? ` · ${r.failureCode}` : ""}
                    </>
                  )}
                </span>
                {r.status === "RUNNING" || r.status === "AWAITING_HUMAN" ? (
                  <Link href={`/applications/${r.id}/live`} className={small}>{r.status === "AWAITING_HUMAN" ? "Take over" : "Watch"}</Link>
                ) : null}
                {r.status === "QUEUED" ? <IdForm id={r.id} action={cancelApplicationAction} danger>Cancel</IdForm> : null}
                {r.status === "FAILED" && r.failureCode === "PREPARED" ? <PreparedActions id={r.id} /> : null}
                {r.status === "FAILED" && r.failureCode !== "PREPARED" && !submission ? <IdForm id={r.id} action={retryApplicationAction}>Retry</IdForm> : null}
              </div>
              {resumeId ? (
                <p className="w-full text-xs">
                  Tailored automatically ·{" "}
                  <a className="underline" href={`/api/tailored-resumes/${resumeId}/preview`} target="_blank" rel="noopener noreferrer">Preview</a>
                </p>
              ) : null}
              {submission?.submittedAt ? (
                <Link href={`/applications/${r.id}/live`} className="w-full text-xs underline">Submitted automatically · view screenshots</Link>
              ) : null}
              {submission && r.status === "FAILED" ? (
                <form action={retryApplicationAction} className="flex w-full flex-wrap items-center gap-3 text-xs">
                  <input type="hidden" name="id" value={r.id} />
                  <span role="alert" className="text-red-600">{SUBMIT_UNKNOWN_MESSAGE}</span>
                  <Link href={`/applications/${r.id}/live`} className="underline">View screenshots</Link>
                  <label className="flex gap-1">
                    <input type="checkbox" name="checkedNotSubmitted" value="yes" required />
                    I checked: it did not go through
                  </label>
                  <button type="submit" className={small}>Retry</button>
                </form>
              ) : null}
            </li>
            );
          })}
        </ul>
      )}
    </main>
  );
}

export default function ApplicationsPage({ searchParams }: PageProps<"/applications">) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ApplicationsContent searchParams={searchParams} />
    </Suspense>
  );
}
