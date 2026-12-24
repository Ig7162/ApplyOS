import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { getRunReport } from "@/db/run-reports";
import { loadForecasts } from "@/db/question-forecast";
import { UpcomingQuestions } from "@/components/live/upcoming-questions";
import { listPrepared } from "@/db/prepared";
import { getRunTimeline } from "@/db/run-timeline";
import { RunStepsProvider } from "@/components/live/run-steps";
import { cardClass } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";
import { OpenPreparedForm, PreparedActions, PreparedDetails } from "@/components/review/prepared-list";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { CopyDiagnostics } from "@/components/live/copy-diagnostics";
import { ReviewPanel } from "@/components/live/review-panel";
import { reportKeyring } from "@/lib/report-keyring";
import { WorkdayCard } from "@/components/workday/workday-card";
import { getWorkdayPrompt } from "@/db/workday-accounts";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { LiveViewer } from "@/components/live/live-viewer";
import { SubmissionEvidence } from "@/components/live/submission-evidence";
import { TailoredResumeCard } from "@/components/resume/tailored-section";
import { JobFitPanel } from "@/components/job-fit/job-fit-panel";
import { ReferralPanel } from "@/components/network/referral-panel";
import { CompanyBriefCard } from "@/components/company-brief/company-brief-card";
import { HiringManagerCard } from "@/components/hiring-manager/hiring-manager-card";
import { verifySession } from "@/lib/session";

async function LiveContent({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const app = await getOwnedLiveSummary(db, userId, parsed.data);
  if (!app) notFound();
  const report = await getRunReport(db, userId, app.id, reportKeyring());
  const prepared = app.failureCode === "PREPARED" ? (await listPrepared(db, userId, app.id))[0] : undefined;
  const timeline = await getRunTimeline(db, userId, app.id);
  const workday = await getWorkdayPrompt(db, userId, app.id);
  // The viewer refreshes this page on every status change, so it is current at the first handoff.
  const upcoming = prepared || (app.status !== "SUBMITTED" && app.status !== "FAILED")
    ? (await loadForecasts(db, userId, [app.id], reportKeyring())).get(app.id)
    : undefined;
  const steps = (timeline?.steps ?? []).map((s) => ({
    attempt: timeline!.attempt, seq: s.seq, at: s.at.toISOString(), kind: s.kind, label: s.label, counts: s.counts,
  }));
  // Screenshot keys stay on the server: the browser only gets signed links that expire.
  const snapshots: Record<number, string> = {};
  for (const s of timeline?.steps ?? []) {
    if (s.snapshotKey) snapshots[s.seq] = `/api/files/${signStorageKey(storageSigningSecret(), s.snapshotKey, 300)}`;
  }

  return (
    <main className={`${pageClass} max-sm:pb-44`}>
      <PageHeader title={`${app.role} at ${app.company}`} />
      {prepared ? (
        <section className={`${cardClass} flex flex-wrap items-center justify-between gap-3`}>
          <PreparedDetails item={prepared} now={new Date()} />
          <PreparedActions id={app.id} />
        </section>
      ) : null}
      {workday ? <WorkdayCard key={workday.handoffId} applicationId={app.id} prompt={workday} canCreate={usableVaultKeyring() !== null} /> : null}
      <RunStepsProvider
        key={app.attemptCount}
        applicationId={app.id}
        initial={steps}
        snapshots={snapshots}
        live={app.status !== "SUBMITTED" && app.status !== "FAILED"}
      >
        <LiveViewer
          applicationId={app.id}
          {...(prepared ? { preparedAction: <OpenPreparedForm id={app.id} /> } : {})}
          initial={{ status: app.status, failureCode: app.failureCode, humanActionReason: app.humanActionReason, humanActionDetail: app.humanActionDetail }}
        />
      </RunStepsProvider>
      {upcoming ? (
        <section id="upcoming" aria-labelledby="upcoming-title" className={`${cardClass} flex flex-col gap-3`}>
          <h2 id="upcoming-title" className="text-lg font-semibold">Questions coming up</h2>
          <UpcomingQuestions applicationId={app.id} questions={upcoming} />
        </section>
      ) : null}
      {app.failureCode === "SUBMIT_UNKNOWN" ? <p role="alert" className="text-sm text-danger-ink">{SUBMIT_UNKNOWN_MESSAGE}</p> : null}
      <SubmissionEvidence userId={userId} applicationId={app.id} />
      {prepared && !report ? null : <ReviewPanel
        report={report}
        awaiting={app.status === "AWAITING_HUMAN"}
        submitted={app.status === "SUBMITTED"}
        fix={app.status === "AWAITING_HUMAN" || prepared ? { applicationId: app.id, prepared: prepared !== undefined } : undefined}
      />}
      <TailoredResumeCard userId={userId} applicationId={app.id} />
      <CompanyBriefCard userId={userId} applicationId={app.id} />
      <HiringManagerCard userId={userId} applicationId={app.id} role={app.role} />
      <JobFitPanel userId={userId} applicationId={app.id} />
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
