import { defaultReason, sourceLine } from "@/domain/answer-source";
import { isCorrectable } from "@/domain/corrections";
import type { FillReportEntry } from "@/domain/fill-report";
import { answerFix, prefillValues } from "@/domain/inline-fix";
import { WrongAnswerControl } from "./wrong-answer";

/** Where one answer came from, in one muted line. */
export function SourceLine({ entry }: { entry: FillReportEntry }) {
  const line = sourceLine(entry);
  return line ? <p className="break-words text-xs text-muted">{line}</p> : null;
}

/** What an AI-written answer rests on, and the words in it that nothing the user has said shows. */
export function BasedOn({ entry }: { entry: FillReportEntry }) {
  if (entry.outcome !== "AI_DRAFT" || entry.value === undefined) return null;
  const { basis, vague } = entry.from ?? {};
  const none = basis && basis.profile.length === 0 && basis.posting.length === 0;
  return (
    <div className="flex flex-col gap-0.5 text-xs">
      {vague && vague.length > 0 ? (
        <p className="break-words text-warn-ink">Check that this is true: {vague.map((v) => `“${v}”`).join(", ")}. Your profile doesn&apos;t say it.</p>
      ) : null}
      {basis && basis.profile.length > 0 ? <p className="break-words text-muted">Based on your profile: {basis.profile.join(" · ")}</p> : null}
      {basis && basis.posting.length > 0 ? <p className="break-words text-muted">From the job post: {basis.posting.join(" · ")}</p> : null}
      {none ? <p className="text-muted">The AI didn&apos;t name anything in your profile that this is based on.</p> : null}
    </div>
  );
}

/** Opens the very resume file that went on the form. */
export function OpenResume({ applicationId }: { applicationId: string }) {
  return <a href={`/api/applications/${applicationId}/resume-file`} target="_blank" rel="noopener" className="tap text-sm text-link underline">Open the file</a>;
}

/** A self-ID row: its answer is never kept, so the source line says all there is to say. */
export const onlySourceLine = (entry: FillReportEntry): boolean => entry.source === "eeo" && entry.value === undefined && sourceLine(entry) !== "";

/** The answer as kept, or what stands in for one that was not. */
export function AnswerText({ entry }: { entry: FillReportEntry }) {
  if (onlySourceLine(entry)) return null;
  return <p className="whitespace-pre-wrap break-words">{entry.value ?? <span className="text-muted">Not saved. Read it in the live view.</span>}</p>;
}

export interface WrongOffer {
  applicationId: string;
  /** The form is waiting or prepared, so a correction fixes it now. */
  open: boolean;
  prepared: boolean;
}

/** "This is wrong" for one answered entry, or nothing. Never offer it in demo mode (values are masked). */
export function WrongControl({ entry, all, offer }: { entry: FillReportEntry; all: readonly FillReportEntry[]; offer: WrongOffer | null }) {
  if (!offer || !isCorrectable(entry)) return null;
  const fix = answerFix(entry, all, offer.prepared);
  return (
    <WrongAnswerControl
      applicationId={offer.applicationId}
      label={entry.label}
      fix={fix}
      initial={fix ? prefillValues(entry, fix) : []}
      reason={defaultReason(entry)}
      open={offer.open}
    />
  );
}
