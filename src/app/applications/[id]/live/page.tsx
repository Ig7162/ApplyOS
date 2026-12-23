import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { getRunReport } from "@/db/run-reports";
import { listPrepared } from "@/db/prepared";
import { OpenPreparedForm, PreparedActions, PreparedDetails } from "@/components/review/prepared-list";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { CopyDiagnostics } from "@/components/live/copy-diagnostics";
import { ReviewPanel } from "@/components/live/review-panel";
import { reportKeyring } from "@/lib/report-keyring";
import { LiveViewer } from "@/components/live/live-viewer";
import { SubmissionEvidence } from "@/components/live/submission-evidence";
import { TailoredResumeCard } from "@/components/resume/tailored-section";
import { ReferralPanel } from "@/components/network/referral-panel";
import { verifySession } from "@/lib/session";

async function LiveContent({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const app = await getOwnedLiveSummary(db, userId, parsed.data);
  if (!app) notFound();
  const report = await getRunReport(db, userId, app.id, reportKeyring());
  const prepared = app.failureCode === "PREPARED" ? (await listPrepared(db, userId, app.id))[0] : undefined;

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 p-4 pt-14 max-sm:pb-44 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="min-w-0 break-words text-xl font-semibold sm:text-2xl">{app.role} at {app.company}</h1>
        <nav className="flex gap-4">
          <Link href="/review" className="tap text-sm underline">Review</Link>
          <Link href="/dashboard" className="tap text-sm underline">Dashboard</Link>
        </nav>
      </header>
      {prepared ? (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
          <PreparedDetails item={prepared} now={new Date()} />
          <PreparedActions id={app.id} />
        </section>
      ) : null}
      <LiveViewer
        key={app.attemptCount}
        applicationId={app.id}
        {...(prepared ? { preparedAction: <OpenPreparedForm id={app.id} /> } : {})}
        initial={{ status: app.status, failureCode: app.failureCode, humanActionReason: app.humanActionReason, humanActionDetail: app.humanActionDetail }}
      />
      {app.failureCode === "SUBMIT_UNKNOWN" ? <p role="alert" className="text-sm text-red-600">{SUBMIT_UNKNOWN_MESSAGE}</p> : null}
      <SubmissionEvidence userId={userId} applicationId={app.id} />
      <ReviewPanel report={report} awaiting={app.status === "AWAITING_HUMAN"} />
      <TailoredResumeCard userId={userId} applicationId={app.id} awaiting={app.status === "AWAITING_HUMAN"} />
      <ReferralPanel userId={userId} company={app.company} role={app.role} />
      <CopyDiagnostics applicationId={app.id} />
    </main>
  );
}

export default function LivePage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <LiveContent params={params} />
    </Suspense>
  );
}
