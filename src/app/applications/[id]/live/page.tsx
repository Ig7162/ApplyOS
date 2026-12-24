import { Suspense, type ReactNode } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { getRunReport } from "@/db/run-reports";
import { loadForecasts } from "@/db/question-forecast";
import { UpcomingQuestions } from "@/components/live/upcoming-questions";
import { listPrepared } from "@/db/prepared";
import { getRunTimeline } from "@/db/run-timeline";
import { RunStepsProvider } from "@/components/live/run-steps";
import { cardClass } from "@/components/ui/card";
import { FeatureCard } from "@/components/ui/feature-card";
import { formatReportCounts } from "@/domain/fill-report";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";
import { OutcomeSection } from "@/components/applications/outcome-section";
import { OpenPreparedForm, PreparedActions, PreparedDetails } from "@/components/review/prepared-list";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { CopyDiagnostics } from "@/components/live/copy-diagnostics";
import { ReviewPanel } from "@/components/live/review-panel";
import { reportKeyring } from "@/lib/report-keyring";
import { WorkdayCard } from "@/components/workday/workday-card";
import { getPreparedWorkdayPrompt, getWorkdayPrompt } from "@/db/workday-accounts";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { LiveViewer } from "@/components/live/live-viewer";
import { SubmissionEvidence } from "@/components/live/submission-evidence";
import { CoverLetterSection } from "@/components/cover-letter/cover-letter-section";
import { TailoredResumeCard } from "@/components/resume/tailored-section";
import { ScreeningCard } from "@/components/screening/screening-card";
import { JobFitPanel } from "@/components/job-fit/job-fit-panel";
import { ReferralPanel } from "@/components/network/referral-panel";
import { CompanyBriefCard } from "@/components/company-brief/company-brief-card";
import { HiringManagerCard } from "@/components/hiring-manager/hiring-manager-card";
import { verifySession } from "@/lib/session";

/** A labelled group of secondary cards. */
function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="mt-4 flex flex-col gap-3">
      <p aria-hidden className="text-sm font-semibold uppercase tracking-wide text-muted">{title}</p>
      {children}
    </section>
  );
}

async function LiveContent({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const found = await getOwnedLiveSummary(db, userId, parsed.data);
  if (!found) notFound();
  const demo = await loadDemo(db, userId);
  const app = demo.mask(found);
  const report = demo.mask(await getRunReport(db, userId, app.id, reportKeyring()));
  const prepared = demo.mask(app.failureCode === "PREPARED" ? (await listPrepared(db, userId, app.id))[0] : undefined);
  const timeline = await getRunTimeline(db, userId, app.id);
  const workday = demo.mask((await getWorkdayPrompt(db, userId, app.id)) ?? (prepared ? await getPreparedWorkdayPrompt(db, userId, app.id) : null));
  // The viewer refreshes this page on every status change, so it is current at the first handoff.
  const upcoming = prepared || (app.status !== "SUBMITTED" && app.status !== "FAILED")
    ? (await loadForecasts(db, userId, [app.id], reportKeyring())).get(app.id)
    : undefined;
  const steps = (timeline?.steps ?? []).map((s) => ({
    attempt: timeline!.attempt, seq: s.seq, at: s.at.toISOString(), kind: s.kind, label: demo.mask(s.label), counts: s.counts,
  }));
  // Screenshot keys stay on the server: the browser only gets signed links that expire.
  const snapshots: Record<number, string> = {};
  // Screenshots show the filled form, so demo mode leaves them out.
  for (const s of demo.on ? [] : (timeline?.steps ?? [])) {
    if (s.snapshotKey) snapshots[s.seq] = `/api/files/${signStorageKey(storageSigningSecret(), s.snapshotKey, 300)}`;
  }

  const needsNow = app.status === "AWAITING_HUMAN" || prepared !== undefined;
  const review = prepared && !report ? null : (
    <ReviewPanel
      report={report}
      awaiting={app.status === "AWAITING_HUMAN"}
      submitted={app.status === "SUBMITTED"}
      bare={!needsNow && report !== null}
      fix={!demo.on && needsNow ? { applicationId: app.id, prepared: prepared !== undefined } : undefined}
    />
  );

  return (
    <main className={`${pageClass} max-sm:pb-44`}>
      <PageHeader title={`${app.role} at ${app.company}`} />
      {app.failureCode === "SUBMIT_UNKNOWN" ? <p role="alert" className="rounded-xl bg-danger px-4 py-3 text-sm font-medium text-danger-ink">{SUBMIT_UNKNOWN_MESSAGE}</p> : null}
      {app.status === "SUBMITTED" ? <OutcomeSection userId={userId} applicationId={app.id} /> : null}
      {prepared ? (
        <section className={`${cardClass} flex flex-wrap items-center justify-between gap-3`}>
          <PreparedDetails item={prepared} now={new Date()} />
          <PreparedActions id={app.id} />
        </section>
      ) : null}
      {workday ? <WorkdayCard key={workday.handoffId} applicationId={app.id} prompt={workday} canCreate={usableVaultKeyring() !== null} demo={demo.on} /> : null}
      {demo.on ? null : <SubmissionEvidence userId={userId} applicationId={app.id} />}
      <RunStepsProvider
        key={app.attemptCount}
        applicationId={app.id}
        initial={steps}
        snapshots={snapshots}
        live={app.status !== "SUBMITTED" && app.status !== "FAILED"}
      >
        <LiveViewer
          applicationId={app.id}
          demo={demo.on}
          needs={needsNow && review ? <div className={cardClass}>{review}</div> : null}
          {...(prepared ? { preparedAction: <OpenPreparedForm id={app.id} /> } : {})}
          initial={{ status: app.status, failureCode: app.failureCode, humanActionReason: app.humanActionReason, humanActionDetail: app.humanActionDetail }}
        />
      </RunStepsProvider>
      {needsNow || !review ? null : report ? (
        <FeatureCard collapsible title="What was filled" status={formatReportCounts(report.readable ? report.view.counts : report.counts, app.status === "SUBMITTED")}>
          {review}
        </FeatureCard>
      ) : (
        review
      )}
      <Group title="Resume and letter">
        <TailoredResumeCard userId={userId} applicationId={app.id} />
        <CoverLetterSection userId={userId} applicationId={app.id} />
      </Group>
      <Group title="Prepare and research">
        {upcoming ? (
          <FeatureCard collapsible id="upcoming" title="Questions coming up" status={`${upcoming.length} ${upcoming.length === 1 ? "question" : "questions"} this site may ask later`}>
            <UpcomingQuestions applicationId={app.id} questions={upcoming} />
          </FeatureCard>
        ) : null}
        <CompanyBriefCard userId={userId} applicationId={app.id} />
        <JobFitPanel userId={userId} applicationId={app.id} />
        <ScreeningCard userId={userId} applicationId={app.id} />
        <HiringManagerCard userId={userId} applicationId={app.id} role={app.role} />
        <ReferralPanel userId={userId} company={app.company} role={app.role} />
      </Group>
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
