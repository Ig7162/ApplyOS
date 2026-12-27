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
const RESUME = { DRAFT: "Tailored resume: ready to review", APPROVED: "Tailored resume: approved", REJECTED: "Tailored resume: using your original" };

/** The body of one batch review card. Server component. */
export function BatchCardBody({ card, now, proof, demo = false }: { card: BatchCard; now: Date; proof?: ProofView | null | undefined; demo?: boolean }) {
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="break-words text-lg font-semibold">{card.role} at {card.company}</h2>
        <p className={muted}>
          {card.ats ? (ATS[card.ats] ?? card.ats) : "Other site"}
          {card.fit !== null ? ` · fit ${card.fit}` : ""}
          {card.kind === "waiting" ? ` · ${proof?.proven ? "ready for your review" : "filled, not checked yet"}, waiting ${formatWait(card.since, now)}` : " · prepared"}
        </p>
        <p className="text-sm font-medium">Left to do: {(card.prepared ? emptyParkReason({ reason: card.prepared.reason, filled: card.prepared.filled, needs: card.prepared.needs.length, notes: card.prepared.notes }) : null) ?? whatsLeft(card.prepared ? card.prepared.reason : "FINAL_REVIEW", card.prepared?.needs ?? [])}</p>
        {/* The prepared details below say it for parked cards. */}
        {card.postingClosed && !card.prepared?.postingClosed ? <p className="text-sm font-medium text-danger-ink">Posting closed</p> : null}
        <p className={muted}>{card.tailored ? RESUME[card.tailored] : "No tailored resume"}</p>
      </header>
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
