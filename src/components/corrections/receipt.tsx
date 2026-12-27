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
