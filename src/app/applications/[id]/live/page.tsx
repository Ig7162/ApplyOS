import Link from "next/link";
import { DiscardedNotice } from "@/components/applications/discarded-notice";
import { Presence } from "@/components/presence/presence";
import { ENDING_TITLES, FINISHING, preparedEnding } from "@/domain/ending";
import { Suspense, type ReactNode } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { PhoneAsk } from "@/components/ask/phone-ask";
import { notFound } from "next/navigation";
import { XrayQueuedNote } from "@/components/xray/notices";
import { NotReadyCard } from "@/components/applications/not-ready";
import { heldForReadiness } from "@/db/site-readiness";
import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { loadSaveOffers } from "@/db/profile-save";
import { isSubmitLocked } from "@/db/submit-lock";
import { getSubmitState, noButtonMessage } from "@/db/ready";
import { getRunReport } from "@/db/run-reports";
import { loadForecasts } from "@/db/question-forecast";
import { UpcomingQuestions } from "@/components/live/upcoming-questions";
import { listPrepared } from "@/db/prepared";
import { cardClass } from "@/components/ui/card";
import { ProofLine } from "@/components/proof/proof-line";
import { loadProofViews } from "@/lib/proof-load";
import { getRunTimeline } from "@/db/run-timeline";
import { RunStepsProvider } from "@/components/live/run-steps";
import { buttonClass } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { formatReportCounts } from "@/domain/fill-report";
import { pageClass } from "@/components/ui/page";
import { signStorageKey } from "@/lib/storage";
import { storageSigningSecret } from "@/lib/storage-server";
import { OutcomeSection } from "@/components/applications/outcome-section";
import { SentCard } from "@/components/applications/sent-card";
import { ResumeChoiceCard } from "@/components/applications/resume-choice-card";
import { FlagLines } from "@/components/jobs/posting-flags";
import { flagsForApplications } from "@/db/posting-flags";
import { NotesCard } from "@/components/applications/notes-card";
import { DiscardPreparedItem, OpenPostingLink, OpenPreparedForm, PreparedDetails } from "@/components/review/prepared-list";
import { retryApplicationAction } from "@/app/applications/actions";
import { menuItemClass } from "@/components/ui/menu-item";
import { getTailorSubject } from "@/db/tailored-resumes";
import { reviewSections } from "@/domain/fill-report";
import { inlineFix } from "@/domain/inline-fix";
import { atsName } from "@/lib/ats-name";
import { CopyDiagnostics } from "@/components/live/copy-diagnostics";
import { ReviewPanel } from "@/components/live/review-panel";
import { reportKeyring } from "@/lib/report-keyring";
import { SiteAccountCard } from "@/components/accounts/site-account-card";
import { getPreparedSiteAccountPrompt, getSiteAccountPrompt } from "@/db/site-accounts";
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
import { buildQuestions } from "@/domain/ask-flow";
import { isSiteBlockedNotes } from "@/domain/block-page";
import { preparedCard } from "@/domain/prepared-card";
import { sendFactsOf } from "@/lib/send-facts-load";
import { canApplyByHand } from "@/domain/my-details";
import { listClearanceWarnings } from "@/db/posting-warnings";
import { CLEARANCE_WARNING } from "@/domain/posting-requirements";

/** Retry for a failed run. After a press of Submit nobody knows about, it needs the "I checked" box. */
function RetryForm({ id, unknown }: { id: string; unknown: boolean }) {
  return (
    <form action={retryApplicationAction} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="id" value={id} />
      {unknown ? (
        <>
          <Link href="#submission-title" className="tap text-sm text-link underline">View screenshots</Link>
          <label className="flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" name="checkedNotSubmitted" value="yes" required />
            I checked: it did not go through
          </label>
        </>
      ) : null}
      <button type="submit" className={buttonClass(unknown ? "secondary" : "primary", "max-sm:w-full")}>Retry</button>
    </form>
  );
}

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
  const site = demo.mask((await getSiteAccountPrompt(db, userId, app.id)) ?? (prepared ? await getPreparedSiteAccountPrompt(db, userId, app.id) : null));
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

  const subject = await getTailorSubject(db, userId, app.id);
  const notReady = app.status === "QUEUED" ? (await heldForReadiness(db, userId, { ids: [app.id] })).get(app.id) : undefined;
  const finalReview = app.status === "AWAITING_HUMAN" ? app.humanActionReason === "FINAL_REVIEW" : prepared?.reason === "FINAL_REVIEW";
  const proof = finalReview ? demo.mask((await loadProofViews(db, userId, [app.id], { demo: demo.on })).get(app.id) ?? null) : null;
  const noButton = app.humanActionReason === "FINAL_REVIEW" ? (await getSubmitState(db, userId, app.id))?.noButton : null;
  const submitLocked = app.status === "AWAITING_HUMAN" && (await isSubmitLocked(db, userId));
  const submitBlocked = noButton ? noButtonMessage(noButton) : null;
  const clearanceAsked = (await listClearanceWarnings(db, userId, [app.id], reportKeyring())).has(app.id);
  const flags = app.status === "SUBMITTED" ? undefined : (await flagsForApplications(db, userId, [app.id], new Date())).get(app.id);
  const needsNow = app.status === "AWAITING_HUMAN" || prepared !== undefined;
  const saves = !demo.on && needsNow && report?.readable ? await loadSaveOffers(db, userId, report.view.needsYou, reportKeyring()) : {};
  const fix = !demo.on && needsNow ? { applicationId: app.id, prepared: prepared !== undefined, saves } : undefined;
  const panel = (only?: "needs" | "rest") => (
    <ReviewPanel
      report={report}
      awaiting={app.status === "AWAITING_HUMAN"}
      submitted={app.status === "SUBMITTED"}
      finalReview={app.humanActionReason === "FINAL_REVIEW"}
      bare={needsNow || report !== null}
      fix={fix}
      wrong={demo.on ? undefined : { applicationId: app.id, open: needsNow, prepared: prepared !== undefined }}
      {...(only ? { only } : {})}
    />
  );
  const view = report?.readable ? report.view : null;
  const all = view ? [...view.needsYou, ...view.ai, ...view.filled, ...view.autoAck, ...view.skipped] : [];
  const sections = view ? reviewSections(view) : null;
  const needsCount = sections?.needsYou.length ?? 0;
  const hasQuestion = needsNow && buildQuestions(all, { prepared: prepared !== undefined, demo: demo.on }).some((q) => q.status !== "saved");
  const inline = fix !== undefined && sections !== null && sections.needsYou.some((e) => inlineFix(e, all) !== null);
  const answered = view ? view.ai.length + view.filled.length + view.autoAck.length + (sections?.skipped.length ?? 0) : 0;
  const workdayCard = workday ? <WorkdayCard key={workday.handoffId} applicationId={app.id} prompt={workday} canCreate={usableVaultKeyring() !== null} demo={demo.on} flat />
    : site ? <SiteAccountCard key={site.handoffId} applicationId={app.id} prompt={site} canCreate={usableVaultKeyring() !== null} demo={demo.on} flat /> : null;
  const counts = report ? formatReportCounts(report.readable ? report.view.counts : report.counts, app.status === "SUBMITTED") : null;
  const byHand = !demo.on && canApplyByHand({
    status: app.status, failureCode: app.failureCode, reason: app.humanActionReason,
    ending: prepared ? preparedEnding(prepared).ending : null, notReady: notReady !== undefined, sent: prepared?.sent ?? false,
  });
  // An unreadable report says so in the task card.
  const showTaskPanel = needsNow && report !== null && (view === null || needsCount > 0);

  return (
    <main className={`${pageClass} max-w-[76rem]! max-sm:pb-28`}>
      <PhoneAsk applicationId={app.id} needsUser={hasQuestion} />
      {hasQuestion ? (
        <Link href={`/applications/${app.id}/ask`} className="tap mb-2 inline-flex min-h-11 items-center text-sm text-link underline">Answer one question at a time</Link>
      ) : null}
      {byHand ? (
        <Link href={`/my-details?job=${app.id}`} className="tap mb-2 inline-flex min-h-11 items-center text-sm text-link underline">Apply it yourself: copy my details</Link>
      ) : null}
      <Presence applicationId={app.id} />
      <DiscardedNotice userId={userId} only={app.id} />
      {app.autoReturn && (app.status === "QUEUED" || app.status === "RUNNING") ? <p role="status" className="mb-3 rounded-lg bg-inset p-3 text-sm">{FINISHING}</p> : null}
      {app.status === "QUEUED" && !notReady ? <XrayQueuedNote userId={userId} applicationId={app.id} /> : null}
      {clearanceAsked ? <p role="alert" className="mb-3 rounded-lg bg-warn p-3 text-sm text-warn-ink">{CLEARANCE_WARNING}.</p> : null}
      {flags ? <div className="mb-3"><FlagLines flags={flags} /></div> : null}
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
          savedAccount={workday?.account?.status}
          notReady={notReady ? <NotReadyCard id={app.id} reason={notReady} jobUrl={subject?.jobUrl} demo={demo.on} /> : undefined}
          header={{ company: app.company, role: app.role, ats: atsName(subject?.jobUrl) }}
          task={showTaskPanel || workdayCard ? (
            <>
              {workdayCard}
              {showTaskPanel ? panel("needs") : null}
            </>
          ) : null}
          inline={inline}
          {...(prepared
            ? {
                prepared: <PreparedDetails item={prepared} now={new Date()} headed />,
                preparedTitle: preparedCard(prepared).title,
                preparedState: { label: ENDING_TITLES[preparedEnding(prepared).ending], stuck: preparedEnding(prepared).ending === "CANT" },
                preparedSentence: preparedCard(prepared).sentence,
                // One filled button: beside an account card that offers to create it, that one leads.
                preparedAction: prepared.postingClosed && !prepared.sent && subject?.jobUrl ? (
                  <OpenPostingLink href={subject.jobUrl} />
                ) : isSiteBlockedNotes(prepared.notes) && subject?.jobUrl ? (
                  <div className="flex flex-wrap gap-2">
                    <OpenPostingLink href={subject.jobUrl} />
                    <OpenPreparedForm id={app.id} variant="secondary" />
                  </div>
                ) : <OpenPreparedForm id={app.id} variant={(workday || site) && usableVaultKeyring() !== null ? "secondary" : "primary"} label={prepared.reason === "FINAL_REVIEW" && !prepared.proof?.proven ? "Open & check" : undefined} />,
                preparedMenu: <DiscardPreparedItem id={app.id} className={`${menuItemClass} text-danger-ink`} />,
              }
            : {})}
          evidence={demo.on ? null : <SubmissionEvidence userId={userId} applicationId={app.id} submitted={app.status === "SUBMITTED"} />}
          retry={<RetryForm id={app.id} unknown={app.failureCode === "SUBMIT_UNKNOWN"} />}
          submitted={app.status === "SUBMITTED" ? <OutcomeSection userId={userId} applicationId={app.id} /> : null}
          sendFacts={sendFactsOf(report)}
          support={<CopyDiagnostics applicationId={app.id} />}
          initial={{ submitLocked, submitBlocked, proven: proof?.proven === true, needs: app.status === "AWAITING_HUMAN" ? (sections?.needsYou.map((e) => e.label) ?? []) : [], status: app.status, failureCode: app.failureCode, humanActionReason: app.humanActionReason, humanActionDetail: app.humanActionDetail }}
        />
      </RunStepsProvider>
      {finalReview ? <div className={`${cardClass} mb-4`}><ProofLine view={proof} /></div> : null}
      {needsNow ? (
        answered > 0 ? (
          <FeatureCard
            collapsible
            // AI answers are read before anything is submitted.
            defaultOpen={(view?.ai.length ?? 0) > 0 || all.some((e) => e.flag)}
            title="What was filled"
            status={counts}
          >
            {panel("rest")}
          </FeatureCard>
        ) : null
      ) : report ? (
        <FeatureCard collapsible title="What was filled" status={counts}>
          {panel()}
        </FeatureCard>
      ) : null}
      {app.status === "SUBMITTED" ? <SentCard userId={userId} applicationId={app.id} /> : null}
      <NotesCard userId={userId} applicationId={app.id} />
      <Group title="Resume and letter">
        {app.status === "QUEUED" || prepared || (app.status === "FAILED" && app.failureCode !== "SUBMIT_UNKNOWN") ? <ResumeChoiceCard userId={userId} applicationId={app.id} /> : null}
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
