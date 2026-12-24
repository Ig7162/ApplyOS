import type { RunReport } from "@/db/run-reports";
import { formatReportCounts, requiredLeft, reviewSections, type FillReportEntry } from "@/domain/fill-report";
import { CopyButton } from "./copy-button";
import { inlineFix } from "@/domain/inline-fix";
import { BUSY_NOTE, FAILED_NOTE, InlineFixForm } from "./inline-fix";

const heading = "text-sm font-semibold";
const list = "flex flex-col divide-y divide-line x";
const muted = "text-xs text-muted";

const SOURCES: Record<FillReportEntry["source"], string> = {
  profile: "from your profile",
  saved_answer: "from your saved answers",
  past_answer: "from your past answer",
  eeo: "from your voluntary self-ID answers, not shown",
  ai: "AI",
  page: "already on the page",
  you: "filled by you",
  none: "",
};

function Section({ title, entries, children, danger }: { title: string; entries: FillReportEntry[]; children: (e: FillReportEntry) => React.ReactNode; danger?: boolean }) {
  if (entries.length === 0) return null;
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <h3 className={`${heading} ${danger ? "text-danger-ink" : ""}`}>{title}</h3>
      <ul className={list}>
        {entries.map((e, i) => (
          // Keyed by label (not place), so a half-typed answer stays with its field when the list changes.
          <li key={`${e.label}-${entries.slice(0, i).filter((x) => x.label === e.label).length}`} className="flex flex-col gap-1 p-3">
            {children(e)}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** What the run filled, to read before pressing Submit. Server-rendered from an owner-scoped load. */
export function ReviewPanel({
  report, awaiting, submitted = false, fix,
}: {
  report: RunReport | null;
  awaiting: boolean;
  submitted?: boolean;
  /** Offers inline fixes: the run is waiting for the user, or the application is prepared. */
  fix?: { applicationId: string; prepared: boolean } | undefined;
}) {
  const all = report?.readable ? [...report.view.needsYou, ...report.view.ai, ...report.view.filled, ...report.view.autoAck, ...report.view.skipped] : [];
  // Saving for later needs the key; filling a live form does not.
  const offer = fix && report?.readable && (awaiting || (fix.prepared && report.valuesStored)) ? fix : null;
  const sections = report?.readable ? reviewSections(report.view) : null;
  const done = awaiting && report?.readable === true && requiredLeft(report.view) === 0;
  return (
    <section aria-labelledby="review-title" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="review-title" className="text-lg font-semibold">Review</h2>
        {report ? <p className="text-sm font-medium">{formatReportCounts(report.readable ? report.view.counts : report.counts, submitted)}</p> : null}
      </div>
      {done ? <p role="status" className="text-sm font-medium text-link">All required fields are filled — review and press Submit yourself.</p> : null}
      {!report ? (
        <p className={muted}>What was filled appears here when automation pauses or finishes.</p>
      ) : !report.readable || !sections ? (
        <p className="text-sm text-danger-ink">The saved details can&apos;t be read (the encryption key changed or is missing). Check the form itself.</p>
      ) : (
        <>
          {submitted && report.valuesStored ? null : (
            <p className={muted}>
              {submitted ? "" : "Updates every few seconds while the run is waiting for you."}
              {report.valuesStored ? "" : " Answers were not saved because no encryption key is set."}
            </p>
          )}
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
                      ({e.required ? "required" : "optional"}, {e.outcome === "FAILED" ? "could not fill" : "left blank"})
                    </span>
                  </p>
                  {offer && input ? (
                    <InlineFixForm applicationId={offer.applicationId} label={e.label} fix={input} prepared={offer.prepared} {...(last ? { last } : {})} />
                  ) : offer && e.required ? (
                    <>
                      {last ? <p className="text-sm text-danger-ink">{last === "BUSY" ? BUSY_NOTE : FAILED_NOTE}</p> : null}
                      <p className={muted}>Do this one in the browser.</p>
                    </>
                  ) : null}
                </>
              );
            }}
          </Section>
          <Section title={submitted ? "AI wrote these" : "AI wrote these — read before submitting"} entries={report.view.ai}>
            {(e) => (
              <>
                <p className="font-medium">{e.label}</p>
                {e.value ? (
                  <>
                    <p className="whitespace-pre-wrap break-words">{e.value}</p>
                    <CopyButton text={e.value} label={e.label} />
                  </>
                ) : (
                  <p className={muted}>Answer not saved. Read it in the form.</p>
                )}
              </>
            )}
          </Section>
          <Section title="You agreed to these automatically" entries={report.view.autoAck}>
            {(e) => (
              <p className={`break-words ${e.value?.includes("Arbitration") ? "font-medium text-warn-ink" : ""}`}>
                {e.label}
                <span className={muted}> · {e.value ?? "Acknowledged automatically"}</span>
              </p>
            )}
          </Section>
          <Section title="Filled" entries={report.view.filled}>
            {(e) => (
              <p className="break-words">
                <span className="font-medium">{e.label}</span> → {e.value ?? <span className={muted}>(value not shown)</span>}
                {e.fix?.state === "FILLED" ? <span className="text-link"> · Filled ✓</span> : null}
                {e.fix?.state === "SAVED" ? <span className="text-link"> · Saved ✓, goes in when you open it</span> : null}
                {SOURCES[e.source] ? <span className={muted}> · {SOURCES[e.source]}</span> : null}
              </p>
            )}
          </Section>
          <Section title="Skipped (optional)" entries={sections.skipped}>
            {(e) => <p>{e.label}</p>}
          </Section>
        </>
      )}
    </section>
  );
}
