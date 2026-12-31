import type { RunReport } from "@/db/run-reports";
import { formatReportCounts, requiredLeft, reviewSections, type FillReportEntry } from "@/domain/fill-report";
import { ChangeControl } from "./change-control";
import { CopyButton } from "./copy-button";
import { CheckChip } from "./check-chip";
import { inlineFix } from "@/domain/inline-fix";
import { needsCheck } from "@/domain/answer-source";
import { BasedOn, OpenResume, SourceLine, WrongControl, type WrongOffer, onlySourceLine } from "@/components/corrections/receipt";
import { CorrectionNotice } from "@/components/corrections/wrong-answer";
import { BUSY_NOTE, FAILED_NOTE, InlineFixForm } from "./inline-fix";

const heading = "text-sm font-semibold";
const list = "flex flex-col divide-y divide-line x";
const muted = "text-xs text-muted";

function Section({ title, entries, children, danger, collapsed }: { title: string; entries: FillReportEntry[]; children: (e: FillReportEntry) => React.ReactNode; danger?: boolean; collapsed?: boolean }) {
  if (entries.length === 0) return null;
  const items = (
    <ul className={list}>
      {entries.map((e, i) => (
        // Keyed by label (not place), so a half-typed answer stays with its field when the list changes.
        <li key={`${e.label}-${entries.slice(0, i).filter((x) => x.label === e.label).length}`} className="flex flex-col gap-1 p-3">
          {children(e)}
        </li>
      ))}
    </ul>
  );
  return (
    <section aria-label={title} className="flex flex-col gap-2 text-sm">
      {collapsed ? (
        // Opens by itself once an inline fix lands here, so the result is seen.
        <details open={entries.some((e) => e.fix || e.flag) || undefined}>
          <summary className={`${heading} cursor-pointer py-3`}>{title} ({entries.length})</summary>
          {items}
        </details>
      ) : (
        <>
          <h3 className={`${heading} ${danger ? "text-danger-ink" : ""}`}>{title}</h3>
          {items}
        </>
      )}
    </section>
  );
}

/** What the run filled, to read before pressing Submit. Server-rendered from an owner-scoped load. */
export function ReviewPanel({
  report, awaiting, submitted = false, fix, finalReview, bare = false, only, wrong,
}: {
  report: RunReport | null;
  awaiting: boolean;
  submitted?: boolean;
  /** Offers inline fixes: the run is waiting for the user, or the application is prepared. */
  fix?: { applicationId: string; prepared: boolean; saves?: Record<string, { gap: boolean }> } | undefined;
  /** Inside a card that already has the title and counts. */
  bare?: boolean;
  /** The run waits at the final review: only then is "press Submit yourself" true. */
  finalReview?: boolean;
  /** The live page splits the panel: what needs the user sits in the task card, the rest below. */
  only?: "needs" | "rest";
  /** Offers "This is wrong" on each answer. Never in demo mode. */
  wrong?: WrongOffer | undefined;
}) {
  const all = report?.readable ? [...report.view.needsYou, ...report.view.ai, ...report.view.filled, ...report.view.autoAck, ...report.view.skipped] : [];
  // Saving for later needs the key; filling a live form does not.
  const offer = fix && report?.readable && (awaiting || (fix.prepared && report.valuesStored)) ? fix : null;
  const sections = report?.readable ? reviewSections(report.view) : null;
  const done = finalReview === true && awaiting && report?.readable === true && requiredLeft(report.view) === 0;
  // Read these first: what the model wrote, a guessed wording, a closest match, or a page value that differs.
  const check = report?.readable ? [...report.view.ai, ...report.view.filled.filter(needsCheck)] : [];
  const rest = report?.readable ? report.view.filled.filter((e) => !needsCheck(e)) : [];
  const byAi = new Set(report?.readable ? report.view.ai : []);
  const answer = (e: FillReportEntry) => (
    <>
      <p className="break-words font-medium">{e.label} <CheckChip entry={e} /></p>
      {byAi.has(e) ? (
        e.value ? (
          <>
            <p className="whitespace-pre-wrap break-words">{e.value}</p>
            <CopyButton text={e.value} label={e.label} />
          </>
        ) : (
          <p className={muted}>Answer not saved. Read it in the form.</p>
        )
      ) : onlySourceLine(e) ? null : (
        <p className="break-words">
          {e.value ?? <span className={muted}>(value not shown)</span>}
          {e.fix?.state === "FILLED" ? <span className="text-link"> · Filled ✓</span> : null}
          {e.fix?.state === "SAVED" ? <span className="text-link"> · Saved ✓, goes in when you open it</span> : null}
        </p>
      )}
      <SourceLine entry={e} />
      <BasedOn entry={e} />
      {wrong && e.from?.file ? <OpenResume applicationId={wrong.applicationId} /> : null}
      <div className="flex flex-wrap items-start gap-x-2">
        <ChangeControl entry={e} all={all} offer={offer} />
        <WrongControl entry={e} all={all} offer={wrong ?? null} />
      </div>
    </>
  );
  if (!report) return <p className="text-sm text-muted">What was filled appears here when automation pauses or finishes.</p>;
  return (
    <section aria-label="Review" className="flex flex-col gap-4">
      {bare ? null : (
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="text-lg font-semibold">Review</h2>
          <p className="text-sm font-medium">{formatReportCounts(report.readable ? report.view.counts : report.counts, submitted)}</p>
        </div>
      )}
      {done && only !== "rest" ? <p role="status" className="text-sm font-medium text-link">All required fields are filled — review and press Submit yourself.</p> : null}
      {!report.readable || !sections ? (
        <p className="text-sm text-danger-ink">The saved details can&apos;t be read (the encryption key changed or is missing). Check the form itself.</p>
      ) : (
        <>
          {only === "rest" || (report.valuesStored && (only === "needs" || !awaiting)) ? null : (
            <p className={muted}>
              {awaiting && only !== "needs" ? "Updates every few seconds while the run is waiting for you." : ""}
              {report.valuesStored ? "" : " Answers weren't saved: encryption isn't set up on this server."}
            </p>
          )}
          {only === "rest" ? null : (
          <Section title={submitted ? "Left blank" : "Needs you"} entries={sections.needsYou} danger={!submitted}>
            {(e) => {
              const input = offer ? inlineFix(e, all) : null;
              const last = e.fix?.state === "FAILED" || e.fix?.state === "BUSY" ? e.fix.state : undefined;
              return (
                <>
                  <p className={`break-words ${e.required && !submitted ? "text-danger-ink" : ""}`}>
                    {e.label}
                    <span className={muted}>
                      {" "}
                      ({e.required ? "required" : "optional"}, {offer?.saves?.[e.label]?.gap ? "not in your profile yet" : e.outcome === "FAILED" && !e.note ? "could not fill" : "left blank"})
                    </span>
                  </p>
                  {e.note ? <p className="text-sm text-warn-ink">{e.note}</p> : null}
                  {offer && input ? (
                    <InlineFixForm applicationId={offer.applicationId} primary={only === "needs" && e.label === sections.needsYou.find((x) => inlineFix(x, all))?.label} label={e.label} fix={input} prepared={offer.prepared} save={offer.saves?.[e.label]} {...(last ? { last } : {})} />
                  ) : offer && e.required ? (
                    <>
                      {last ? <p className="text-sm text-danger-ink">{last === "BUSY" ? BUSY_NOTE : FAILED_NOTE}</p> : null}
                      <p className={muted}>Do this one in the browser.</p>
                      {offer.saves?.[e.label]?.gap ? <a href="/setup" className="tap text-sm text-link underline">Add it to your profile for next time</a> : null}
                    </>
                  ) : null}
                </>
              );
            }}
          </Section>
          )}
          {only === "needs" ? null : (
          <>
          {wrong ? <CorrectionNotice applicationId={wrong.applicationId} /> : null}
          <Section title={submitted ? "Worth checking" : "Check these"} entries={check}>
            {answer}
          </Section>
          <Section title="You agreed to these automatically" entries={report.view.autoAck}>
            {(e) => (
              <p className={`break-words ${e.value?.includes("Arbitration") ? "font-medium text-warn-ink" : ""}`}>
                {e.label}
                <span className={muted}> · {e.value ?? "Acknowledged automatically"}</span>
              </p>
            )}
          </Section>
          <Section title="Filled" entries={rest} collapsed>
            {answer}
          </Section>
          <Section title="Skipped (optional)" entries={sections.skipped} collapsed>
            {(e) => <p>{e.label}{e.note ? <span className={muted}> · {e.note}</span> : null}</p>}
          </Section>
          </>
          )}
        </>
      )}
    </section>
  );
}
