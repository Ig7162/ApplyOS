import { OpenResume } from "@/components/corrections/receipt";
import { allEntries } from "@/domain/fill-report";
import { attachedResume, resumeLine } from "@/domain/answer-source";
import { ChangesNote, type ChangesView } from "./changes-note";
import { MarkSeen } from "./seen";
import { ENDING_TITLES, preparedEnding } from "@/domain/ending";
import { emptyParkReason } from "@/domain/stop-reason";
import { ReviewPanel } from "@/components/live/review-panel";
import { ProofLine } from "@/components/proof/proof-line";
import type { ProofView } from "@/lib/proof-view";
import type { BatchCard } from "@/db/batch-review";
import { whatsLeft } from "@/domain/batch-review";
import { formatWait } from "@/domain/wait-time";
import { PreparedDetails } from "./prepared-list";

const muted = "text-sm text-muted";
const ATS: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday" };

/** Which resume is on the form, going by the file that went up: an approved one that never got there is said to be missing. */
function ResumeOnForm({ card, demo }: { card: BatchCard; demo: boolean }) {
  const { report, tailored } = card;
  if (!report?.readable) return null;
  const on = attachedResume(allEntries(report.view));
  const other =
    on?.file?.tailored ? "" : tailored === "APPROVED" ? " You approved a tailored one, but it isn't on this form." : tailored === "DRAFT" ? " A tailored draft is waiting for you to read." : "";
  return (
    <p className="flex flex-wrap items-center gap-x-2 text-sm">
      <span><span className="text-muted">Resume:</span> {!on ? "none on this form." : on.file ? resumeLine(on.file) : "ApplyOS didn't record which version went up."}{other}</span>
      {on?.file && !demo ? <OpenResume applicationId={card.id} /> : null}
    </p>
  );
}

/** The body of one batch review card. Server component. */
export function BatchCardBody({ card, now, proof, demo = false }: { card: BatchCard & { changes?: ChangesView | null }; now: Date; proof?: ProofView | null | undefined; demo?: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="break-words text-lg font-semibold">{card.role} at {card.company}</h2>
        <p className={muted}>
          {card.ats ? (ATS[card.ats] ?? card.ats) : "Other site"}
          {card.fit !== null ? ` · fit ${card.fit}` : ""}
          {card.kind === "waiting" ? ` · ${proof?.notApplication ? "not the application yet" : proof?.proven ? "ready to submit" : "filled, not checked yet"}, waiting ${formatWait(card.since, now)}` : card.prepared ? ` · ${ENDING_TITLES[preparedEnding(card.prepared).ending].toLowerCase()}` : ""}
        </p>
        <p className="text-sm font-medium">Left to do: {(card.prepared ? emptyParkReason({ reason: card.prepared.reason, filled: card.prepared.filled, needs: card.prepared.needs.length, notes: card.prepared.notes, savedAccount: card.prepared.savedAccount }) : null) ?? whatsLeft(card.prepared ? card.prepared.reason : "FINAL_REVIEW", card.prepared?.needs ?? [], card.prepared?.savedAccount)}</p>
        {/* The prepared details below say it for parked cards. */}
        {card.postingClosed && !card.prepared?.postingClosed ? <p className="text-sm font-medium text-danger-ink">Posting closed</p> : null}
        <ResumeOnForm card={card} demo={demo} />
      </header>
      <ChangesNote view={card.changes ?? null} />
      {!demo && card.report?.readable && card.report.valuesStored ? <MarkSeen applicationId={card.id} savedAt={card.report.savedAt.toISOString()} /> : null}
      {card.prepared ? <PreparedDetails item={card.prepared} now={now} /> : null}
      {!card.prepared || card.prepared.reason === "FINAL_REVIEW" ? <ProofLine view={proof ?? null} /> : null}
      {card.detail ? <p className="whitespace-pre-wrap break-words rounded-lg border border-line p-3 text-sm">{card.detail}</p> : null}
      <ReviewPanel
        report={card.report}
        awaiting={false}
        wrong={demo ? undefined : { applicationId: card.id, open: true, prepared: card.kind === "prepared" }}
      />
    </div>
  );
}
