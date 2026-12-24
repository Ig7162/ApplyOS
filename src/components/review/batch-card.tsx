import { ReviewPanel } from "@/components/live/review-panel";
import type { BatchCard } from "@/db/batch-review";
import { whatsLeft } from "@/domain/batch-review";
import { formatWait } from "@/domain/wait-time";
import { PreparedDetails } from "./prepared-list";

const muted = "text-sm text-muted";
const ATS: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday" };
const RESUME = { DRAFT: "Tailored resume: ready to review", APPROVED: "Tailored resume: approved", REJECTED: "Tailored resume: using your original" };

/** The body of one batch review card. Server component. */
export function BatchCardBody({ card, now }: { card: BatchCard; now: Date }) {
  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-col gap-1">
        <h2 className="break-words text-lg font-semibold">{card.role} at {card.company}</h2>
        <p className={muted}>
          {card.ats ? (ATS[card.ats] ?? card.ats) : "Other site"}
          {card.fit !== null ? ` · fit ${card.fit}` : ""}
          {card.kind === "waiting" ? ` · ready for your review, waiting ${formatWait(card.since, now)}` : " · prepared"}
        </p>
        <p className="text-sm font-medium">Left to do: {whatsLeft(card.prepared ? card.prepared.reason : "FINAL_REVIEW", card.prepared?.needs ?? [])}</p>
        {/* The prepared details below say it for parked cards. */}
        {card.postingClosed && !card.prepared?.postingClosed ? <p className="text-sm font-medium text-danger-ink">Posting closed</p> : null}
        <p className={muted}>{card.tailored ? RESUME[card.tailored] : "No tailored resume"}</p>
      </header>
      {card.prepared ? <PreparedDetails item={card.prepared} now={now} /> : null}
      {card.detail ? <p className="whitespace-pre-wrap break-words rounded-lg border border-line p-3 text-sm">{card.detail}</p> : null}
      {/* Needs-you items come first in the panel; the AI-written section is tinted here. */}
      <div className="[&_section[aria-label^='AI']_ul]:border-warn-ink [&_section[aria-label^='AI']_ul]:bg-warn [&_section[aria-label^='AI']_ul]:text-warn-ink">
        <ReviewPanel report={card.report} awaiting={false} />
      </div>
    </div>
  );
}
