import { verificationLabel } from "@/domain/claim-verification";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { listPrepared } from "@/db/prepared";
import { getReadyView, submitOffer } from "@/db/ready";
import { PageSkeleton } from "@/components/page-skeleton";
import { ActionBar, NotNow, ReadyActions, RefreshWhileFilling } from "@/components/ready/ready-actions";
import { NextUp } from "@/components/ready/next-up";
import { OutcomeSection } from "@/components/applications/outcome-section";
import { Presence } from "@/components/presence/presence";
import { OpenPreparedForm } from "@/components/review/prepared-list";
import { ChangeControl } from "@/components/live/change-control";
import { AnswerText, BasedOn, OpenResume, SourceLine, WrongControl } from "@/components/corrections/receipt";
import { CorrectionNotice } from "@/components/corrections/wrong-answer";
import { ChangesNote } from "@/components/review/changes-note";
import { MarkSeen } from "@/components/review/seen";
import { Highlighted } from "@/components/resume/bullet-row";
import { needsCheck, resumeLine } from "@/domain/answer-source";
import { allEntries } from "@/domain/fill-report";
import { diffWords } from "@/domain/word-diff";
import { loadChanges } from "@/lib/changes-load";
import { ProofLine } from "@/components/proof/proof-line";
import { loadProofViews } from "@/lib/proof-load";
import { sendFactsOf } from "@/lib/send-facts-load";
import { CheckChip } from "@/components/live/check-chip";
import { ScreeningCard } from "@/components/screening/screening-card";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { Initial } from "@/components/ui/initial";
import { pageClass } from "@/components/ui/page";
import { FeatureCard } from "@/components/ui/feature-card";
import { FitRing } from "@/components/ui/fit-ring";
import { SiteAccountCard } from "@/components/accounts/site-account-card";
import { getPreparedSiteAccountPrompt } from "@/db/site-accounts";
import { WorkdayCard } from "@/components/workday/workday-card";
import { getTailorSubject } from "@/db/tailored-resumes";
import { getPreparedWorkdayPrompt } from "@/db/workday-accounts";
import { atsName } from "@/lib/ats-name";
import { usableVaultKeyring } from "@/lib/workday-crypto";
import { SUBMIT_UNKNOWN_MESSAGE } from "@/domain/application-transition";
import { reportKeyring } from "@/lib/report-keyring";
import { verifySession } from "@/lib/session";

async function ReadyContent({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const found = await getReadyView(db, userId, parsed.data, reportKeyring());
  if (!found) notFound();
  const demo = await loadDemo(db, userId);
  const view = demo.mask(found);
  const id = parsed.data;
  const workday = view.failureCode === "PREPARED" ? demo.mask(await getPreparedWorkdayPrompt(db, userId, id)) : null;
  const site = view.failureCode === "PREPARED" ? demo.mask(await getPreparedSiteAccountPrompt(db, userId, id)) : null;
  const { report, tailored, resume } = view;
  const counts = report ? (report.readable ? report.view.counts : report.counts) : null;
  const proof = demo.mask((await loadProofViews(db, userId, [id], { demo: demo.on })).get(id) ?? null);
  const blank = report?.readable ? [...report.view.needsYou, ...report.view.skipped] : [];
  const requiredBlank = blank.filter((e) => e.required).length;
  const offer = submitOffer(view, report);
  const filling = view.status === "QUEUED" || view.status === "RUNNING";
  const prepared = view.failureCode === "PREPARED";
  const saved = prepared ? (await listPrepared(db, userId, id))[0] : undefined;
  const closed = saved?.postingClosed === true && !saved.sent;
  const answered = report?.readable ? [...report.view.ai, ...report.view.filled] : [];
  const all = report?.readable ? allEntries(report.view) : [];
  const agreed = report?.readable ? report.view.autoAck : [];
  // Demo mode shows masked values, so nothing is offered for editing there.
  const change = !demo.on && (view.status === "AWAITING_HUMAN" || (prepared && report?.readable === true && report.valuesStored)) ? { applicationId: id, prepared } : null;
  const wrong = demo.on ? null : { applicationId: id, open: view.status === "AWAITING_HUMAN" || prepared, prepared };
  // Read before submitting, essays first: what the model wrote or was unsure of. The rest is folded away.
  const byAi = new Set(report?.readable ? report.view.ai : []);
  const toRead = answered
    .filter((e) => byAi.has(e) || needsCheck(e))
    .sort((a, b) => Number(b.outcome === "AI_DRAFT") - Number(a.outcome === "AI_DRAFT"));
  // The resume has its own card.
  const rest = answered.filter((e) => !toRead.includes(e) && e !== resume?.entry);
  const looking = !demo.on && report?.readable === true && report.valuesStored && (view.status === "AWAITING_HUMAN" || prepared);
  const changes = looking ? await loadChanges(db, userId, id, report, reportKeyring()) : null;
  const facts = sendFactsOf(report, changes?.changes.length);
  const sent = view.status === "SUBMITTED";
  const summary = counts
    ? [
        `${counts.filled + counts.ai} filled`,
        `${counts.ai} by AI`,
        counts.needsYou + counts.skipped === 0 ? "nothing blank" : `${counts.needsYou + counts.skipped} blank${requiredBlank > 0 ? `, ${requiredBlank} required` : ", none required"}`,
      ].join(" · ")
    : null;
  const optionalBlank = blank.filter((e) => !e.required);
  const subject = await getTailorSubject(db, userId, id);
  const ats = atsName(subject?.jobUrl);

  const rows = (entries: typeof answered) =>
    entries.map((e, i) => (
      <li key={`${e.label}-${i}`} className="flex flex-col gap-1 px-4 py-3 text-sm sm:px-5">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-muted">
          <span className="break-words">{e.label}</span>
          {byAi.has(e) ? <span className="text-xs font-medium text-link">AI wrote</span> : null}
          <CheckChip entry={e} />
        </p>
        <AnswerText entry={e} />
        <SourceLine entry={e} />
        <BasedOn entry={e} />
        <div className="flex flex-wrap items-start gap-x-2">
          <ChangeControl entry={e} all={all} offer={change} />
          <WrongControl entry={e} all={all} offer={wrong} />
        </div>
      </li>
    ));

  return (
    <main className={`${pageClass} max-w-3xl! max-sm:pb-40`}>
      <Presence applicationId={id} />
      <header className="flex items-center gap-3">
        <Initial name={view.company} />
        <div className="min-w-0 flex-1">
          <h1 className="break-words text-xl font-semibold">{view.company}</h1>
          <p className="break-words text-sm text-muted">{view.role}</p>
          {ats ? <p className="font-mono text-xs text-faint">{ats}</p> : null}
        </div>
      </header>

      {filling ? (
        <p role="status" className="text-sm">Still filling the form. This page updates by itself.</p>
      ) : view.status === "SUBMITTED" ? (
        <p role="status" className="flex items-center gap-2 text-sm"><Badge variant="submitted">Submitted</Badge> This application was submitted.</p>
      ) : view.failureCode === "SUBMIT_UNKNOWN" ? (
        <p role="alert" className="text-sm text-danger-ink">{SUBMIT_UNKNOWN_MESSAGE}</p>
      ) : view.status === "FAILED" && !prepared ? (
        <p role="alert" className="text-sm text-danger-ink">This run ended before it could be submitted.</p>
      ) : closed ? (
        <p className="text-sm">The posting has closed, so there is nothing to send this to.</p>
      ) : prepared ? (
        <p className="text-sm">The form was saved for you. Open it to fill it again up to that place, check it, then submit.</p>
      ) : null}
      {filling ? <RefreshWhileFilling /> : null}
      {view.status === "SUBMITTED" ? <OutcomeSection userId={userId} applicationId={id} /> : null}
      {view.status === "AWAITING_HUMAN" && view.humanActionReason === "FINAL_REVIEW" || (prepared && proof) ? <ProofLine view={proof} /> : null}
      {prepared && site ? <SiteAccountCard key={site.handoffId} applicationId={id} prompt={site} canCreate={usableVaultKeyring() !== null} demo={demo.on} /> : null}
      {prepared && workday ? <WorkdayCard key={workday.handoffId} applicationId={id} prompt={workday} canCreate={usableVaultKeyring() !== null} demo={demo.on} /> : null}

      {looking && report ? <MarkSeen applicationId={id} savedAt={report.savedAt.toISOString()} /> : null}
      <ChangesNote view={changes} />

      <section aria-labelledby="receive-title" className="flex min-w-0 flex-col gap-4">
        <div>
          <h2 id="receive-title" className="break-words text-base font-semibold">{proof?.notApplication && !sent ? "Filled so far" : <>What {view.company} {sent ? "received" : "will receive"}</>}</h2>
          {summary ? <p className={`text-sm ${requiredBlank > 0 ? "text-danger-ink" : "text-muted"}`}>{summary}</p> : null}
        </div>
        {wrong ? <CorrectionNotice applicationId={id} /> : null}
        {requiredBlank > 0 ? (
          <div className={`${cardClass} border-danger-solid/40 text-sm`}>
            <p className="font-medium text-danger-ink">{requiredBlank} required {requiredBlank === 1 ? "field is" : "fields are"} blank</p>
            <ul className="list-disc pl-5">
              {blank.filter((e) => e.required).map((e, i) => <li key={`${e.label}-${i}`}>{e.label}</li>)}
            </ul>
          </div>
        ) : null}
        {toRead.length > 0 ? (
          <section aria-labelledby="read-title" className="flex flex-col gap-2">
            <h3 id="read-title" className="text-sm font-semibold">{sent ? "Worth checking" : "Read these first"}</h3>
            <ul className={`${cardClass} divide-y divide-line p-0!`}>{rows(toRead)}</ul>
          </section>
        ) : report && !report.readable ? (
          <p className="text-sm text-danger-ink">The saved answers can&apos;t be read. Check the form itself.</p>
        ) : null}
        {report?.readable ? (
          <section aria-labelledby="resume-title" className={`${cardClass} flex flex-col gap-3`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 id="resume-title" className="text-sm font-semibold">Resume</h3>
              {tailored?.recorded && !tailored.newer ? (
                <Badge variant={tailored.needsLook === 0 && tailored.saysMore === 0 ? "verified" : "needs-you"}>{verificationLabel(tailored)}</Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-x-3 text-sm">
              <p className="break-words">
                {!resume ? "None on this form." : resume.file ? <span className="font-medium">{resumeLine(resume.file)}</span> : "ApplyOS didn't record which version went up. Check it on the form."}
                {resume?.file && resume.entry.value ? <span className="text-muted"> · {resume.entry.value}</span> : null}
              </p>
              {resume?.file && !demo.on ? <OpenResume applicationId={id} /> : null}
            </div>
            {view.approvedUnused ? <p className="text-sm text-warn-ink">You approved a tailored resume, but it isn&apos;t on this form.</p> : null}
            {tailored?.newer ? <p className="text-sm text-warn-ink">You edited the tailored resume after this file went up. The changes below are from the newer version.</p> : null}
            {tailored && tailored.changed.length === 0 ? <p className="text-sm text-muted">Same bullet wording as your profile.</p> : null}
            {(tailored?.changed ?? []).map((b, i) => {
              const diff = diffWords(b.original, b.text);
              return (
                <div key={i} className="flex flex-col gap-1 border-t border-line pt-2 text-sm">
                  <p className="text-xs text-faint">{b.where}</p>
                  <p><span className="sr-only">Now: </span><Highlighted parts={diff.after} added /></p>
                  <p className="text-muted"><span className="text-xs">Was: </span><Highlighted parts={diff.before} added={false} /></p>
                  {b.vague.length > 0 ? <p className="text-xs text-warn-ink">Check that this is true: {b.vague.map((v) => `“${v}”`).join(", ")}. Your own line doesn&apos;t say it.</p> : null}
                </div>
              );
            })}
          </section>
        ) : null}
        {agreed.length > 0 ? (
          <section aria-labelledby="agreed-title" className={`${cardClass} flex flex-col gap-2 text-sm`}>
            <h3 id="agreed-title" className="font-semibold">Agreed for you, as you allowed</h3>
            <ul className="flex flex-col gap-1">
              {agreed.map((e, i) => (
                <li key={`${e.label}-${i}`} className={`break-words ${e.value?.includes("Arbitration") ? "font-medium text-warn-ink" : "text-muted"}`}>{e.label}</li>
              ))}
            </ul>
          </section>
        ) : null}
        {rest.length > 0 || optionalBlank.length > 0 ? (
          <FeatureCard
            collapsible
            defaultOpen={rest.some((e) => e.fix)}
            title="Every other answer"
            status={[`${rest.length} filled`, optionalBlank.length > 0 ? `${optionalBlank.length} optional left blank` : ""].filter(Boolean).join(" · ")}
          >
            <ul className="-mx-4 divide-y divide-line sm:-mx-5">{rows(rest)}</ul>
            {optionalBlank.length > 0 ? (
              <p className="text-sm text-muted">Optional, left blank: {optionalBlank.map((e) => e.label).join(" · ")}</p>
            ) : null}
          </FeatureCard>
        ) : null}
      </section>

      {view.fit !== null || view.fitReasons.length > 0 ? (
        <section aria-labelledby="fit-title" className="flex flex-col gap-2 text-sm">
          <div className="flex items-center gap-3">
            <h2 id="fit-title" className="text-xs font-medium text-faint">About the fit</h2>
            {view.fit !== null ? <FitRing score={view.fit} /> : null}
          </div>
          <ul className="flex flex-col gap-1.5 text-muted">
            {view.fitReasons.map((r) => (
              <li key={r.text} className="flex gap-2">
                <span aria-hidden className={r.tone === "good" ? "text-success-ink" : "text-warn-ink"}>{r.tone === "good" ? "✓" : "!"}</span>
                {r.text}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {filling ? null : <ScreeningCard userId={userId} applicationId={id} />}

      {prepared ? (
        <ActionBar>
          <div className="flex items-center gap-2 sm:justify-end">
            <NotNow />
            <div className="max-sm:flex-1">
              {closed && saved ? (
                <a href={saved.jobUrl} target="_blank" rel="noopener noreferrer" className={buttonClass("secondary")}>View posting</a>
              ) : (
                <OpenPreparedForm id={id} label={proof?.proven ? undefined : "Open & check"} />
              )}
            </div>
          </div>
        </ActionBar>
      ) : view.status === "SUBMITTED" ? (
        <NextUp userId={userId} applicationId={id} mask={demo.mask} />
      ) : (
        <ReadyActions applicationId={id} company={view.company} locked={view.locked === true} facts={facts} offerSubmit={offer.offer} why={!offer.offer && view.status === "AWAITING_HUMAN" ? offer.why : null} />
      )}
    </main>
  );
}

export default function ReadyPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ReadyContent params={params} />
    </Suspense>
  );
}
