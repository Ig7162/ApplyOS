import { verificationLabel } from "@/domain/claim-verification";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { getReadyView, submitOffer } from "@/db/ready";
import { PageSkeleton } from "@/components/page-skeleton";
import { ActionBar, NotNow, ReadyActions, RefreshWhileFilling } from "@/components/ready/ready-actions";
import { OutcomeSection } from "@/components/applications/outcome-section";
import { Presence } from "@/components/presence/presence";
import { OpenPreparedForm } from "@/components/review/prepared-list";
import { ChangeControl } from "@/components/live/change-control";
import { SourceLine, WrongControl } from "@/components/corrections/receipt";
import { CorrectionNotice } from "@/components/corrections/wrong-answer";
import { needsCheck } from "@/domain/answer-source";
import { ProofLine } from "@/components/proof/proof-line";
import { loadProofViews } from "@/lib/proof-load";
import { CheckChip } from "@/components/live/check-chip";
import { ScreeningCard } from "@/components/screening/screening-card";
import { Badge } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { Initial } from "@/components/ui/initial";
import { pageClass } from "@/components/ui/page";
import { FeatureCard } from "@/components/ui/feature-card";
import { FitRing } from "@/components/ui/fit-ring";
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
  const { report, tailored } = view;
  const counts = report ? (report.readable ? report.view.counts : report.counts) : null;
  const proof = demo.mask((await loadProofViews(db, userId, [id], { demo: demo.on })).get(id) ?? null);
  const blank = report?.readable ? [...report.view.needsYou, ...report.view.skipped] : [];
  const requiredBlank = blank.filter((e) => e.required).length;
  const offer = submitOffer(view, report);
  const filling = view.status === "QUEUED" || view.status === "RUNNING";
  const prepared = view.failureCode === "PREPARED";
  const live = `/applications/${id}/live`;
  const answered = report?.readable ? [...report.view.ai, ...report.view.filled] : [];
  const all = report?.readable ? [...report.view.needsYou, ...report.view.skipped, ...report.view.autoAck, ...answered] : [];
  // Demo mode shows masked values, so nothing is offered for editing there.
  const change = !demo.on && (view.status === "AWAITING_HUMAN" || (prepared && report?.readable === true && report.valuesStored)) ? { applicationId: id, prepared } : null;
  const wrong = demo.on ? null : { applicationId: id, open: view.status === "AWAITING_HUMAN" || prepared, prepared };
  // Read before submitting: what the model wrote or was unsure of. The rest is folded away.
  const byAi = new Set(report?.readable ? report.view.ai : []);
  const toRead = answered.filter((e) => byAi.has(e) || needsCheck(e));
  const rest = answered.filter((e) => !toRead.includes(e));
  const flagged = answered.filter((e) => e.flag === "check").length;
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
        <p className="whitespace-pre-wrap break-words">{e.value ?? <span className="text-muted">Not saved. Read it in the live view.</span>}</p>
        <SourceLine entry={e} />
        <div className="flex flex-wrap items-start gap-x-2">
          <ChangeControl entry={e} all={all} offer={change} />
          <WrongControl entry={e} all={all} offer={wrong} />
        </div>
      </li>
    ));

  return (
    <main className={`${pageClass} max-sm:pb-40`}>
      <Presence applicationId={id} />
      <header className="flex items-center gap-3">
        <Initial name={view.company} />
        <div className="min-w-0 flex-1">
          <h1 className="break-words text-xl font-semibold">{view.company}</h1>
          <p className="break-words text-sm text-muted">{view.role}</p>
          {ats ? <p className="font-mono text-xs text-faint">{ats}</p> : null}
        </div>
        {view.fit !== null ? <FitRing score={view.fit} /> : null}
      </header>

      {filling ? (
        <p role="status" className="text-sm">Still filling the form. This page updates by itself.</p>
      ) : view.status === "SUBMITTED" ? (
        <p role="status" className="flex items-center gap-2 text-sm"><Badge variant="submitted">Submitted</Badge> This application was submitted.</p>
      ) : view.failureCode === "SUBMIT_UNKNOWN" ? (
        <p role="alert" className="text-sm text-danger-ink">{SUBMIT_UNKNOWN_MESSAGE}</p>
      ) : view.status === "FAILED" && !prepared ? (
        <p role="alert" className="text-sm text-danger-ink">This run ended before it could be submitted.</p>
      ) : prepared ? (
        <p className="text-sm">The form was saved for you. Open it to fill it again up to that place, check it, then submit.</p>
      ) : null}
      {filling ? <RefreshWhileFilling /> : null}
      {view.status === "SUBMITTED" ? <OutcomeSection userId={userId} applicationId={id} /> : null}
      {view.status === "AWAITING_HUMAN" && view.humanActionReason === "FINAL_REVIEW" || (prepared && proof) ? <ProofLine view={proof} /> : null}
      {prepared && workday ? <WorkdayCard key={workday.handoffId} applicationId={id} prompt={workday} canCreate={usableVaultKeyring() !== null} demo={demo.on} /> : null}

      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          {counts ? (
            <dl className={`${cardClass} divide-y divide-line py-1! text-sm`}>
              {([
                ["Filled", counts.filled, ""],
                ["Written by AI", counts.ai, counts.ai > 0 ? "text-link" : ""],
                ["Check this", flagged, flagged > 0 ? "text-warn-ink" : ""],
                ["Left blank", counts.needsYou + counts.skipped, requiredBlank > 0 ? "text-danger-ink" : ""],
              ] as const).map(([label, n, tone]) => (
                <div key={label} className="flex justify-between py-2.5">
                  <dt className="text-muted">{label}</dt>
                  <dd className={`font-mono ${tone}`}>{n}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {view.fitReasons.length > 0 ? (
            <section aria-labelledby="fit-title" className="flex flex-col gap-2 text-sm">
              <h2 id="fit-title" className="text-xs font-medium text-faint">About the fit</h2>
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
        </div>

        <div className="flex min-w-0 flex-col gap-4">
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
              <h2 id="read-title" className="text-sm font-semibold">{view.status === "SUBMITTED" ? "Worth checking" : "Check these"}</h2>
              <ul className={`${cardClass} divide-y divide-line p-0!`}>{rows(toRead)}</ul>
            </section>
          ) : report && !report.readable ? (
            <p className="text-sm text-danger-ink">The saved answers can&apos;t be read. Check the form itself.</p>
          ) : null}
          {rest.length > 0 || optionalBlank.length > 0 ? (
            <FeatureCard
              collapsible
              defaultOpen={rest.some((e) => e.fix)}
              title="Other answers"
              status={[`${rest.length} filled`, optionalBlank.length > 0 ? `${optionalBlank.length} optional left blank` : ""].filter(Boolean).join(" · ")}
            >
              <ul className="-mx-4 divide-y divide-line sm:-mx-5">{rows(rest)}</ul>
              {optionalBlank.length > 0 ? (
                <p className="text-sm text-muted">Optional, left blank: {optionalBlank.map((e) => e.label).join(" · ")}</p>
              ) : null}
            </FeatureCard>
          ) : null}
          {tailored ? (
            <section aria-labelledby="resume-title" className={`${cardClass} flex flex-col gap-3`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 id="resume-title" className="text-sm font-semibold">Tailored resume</h2>
                <Badge variant={tailored.allVerified || tailored.needsLook === 0 ? "verified" : "needs-you"}>
                  {tailored.allVerified ? "Every claim verified" : verificationLabel(tailored)}
                </Badge>
              </div>
              {tailored.changed.length === 0 ? <p className="text-sm text-muted">Same bullet wording as your profile.</p> : null}
              {tailored.changed.map((b, i) => (
                <div key={i} className="flex flex-col gap-1 border-t border-line pt-2 text-sm">
                  <p className="text-xs text-faint">{b.where}</p>
                  <p className="text-muted line-through decoration-danger-solid/60"><span className="sr-only">Was: </span>{b.original}</p>
                  <p><span className="sr-only">Now: </span>{b.text}</p>
                </div>
              ))}
            </section>
          ) : null}
          {filling ? null : <ScreeningCard userId={userId} applicationId={id} />}
        </div>
      </div>

      {prepared ? (
        <ActionBar>
          <div className="flex items-center gap-2 sm:justify-end">
            <NotNow />
            <div className="max-sm:flex-1"><OpenPreparedForm id={id} label={proof?.proven ? undefined : "Open & check"} /></div>
          </div>
        </ActionBar>
      ) : view.status === "SUBMITTED" ? (
        <Link href={live} className={buttonClass("secondary", "self-start")}>See the details</Link>
      ) : (
        <ReadyActions applicationId={id} offerSubmit={offer.offer} why={!offer.offer && view.status === "AWAITING_HUMAN" ? offer.why : null} />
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
