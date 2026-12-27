import type { FillReportEntry } from "@/domain/fill-report";
import { changeFix, prefillValues } from "@/domain/inline-fix";
import { ChangeAnswer } from "./inline-fix";

export interface FixOffer {
  applicationId: string;
  prepared: boolean;
}

/** The "Change" action of one answered report entry, or nothing. Never offer it in demo mode (values are masked). */
export function ChangeControl({ entry, all, offer }: { entry: FillReportEntry; all: readonly FillReportEntry[]; offer: FixOffer | null }) {
  const fix = offer ? changeFix(entry, all, offer.prepared) : null;
  if (!offer || !fix) return null;
  const last = entry.fix?.state === "FAILED" || entry.fix?.state === "BUSY" ? entry.fix.state : undefined;
  return <ChangeAnswer applicationId={offer.applicationId} label={entry.label} fix={fix} prepared={offer.prepared} initial={prefillValues(entry, fix)} {...(last ? { last } : {})} />;
}
