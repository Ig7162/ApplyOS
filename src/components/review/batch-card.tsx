import { ReviewPanel } from "@/components/live/review-panel";
import type { BatchCard } from "@/db/batch-review";
import { formatWait } from "@/domain/wait-time";
import { PreparedDetails } from "./prepared-list";

const muted = "text-sm text-zinc-600 dark:text-zinc-400";
const ATS: Readonly<Record<string, string>> = { greenhouse: "Greenhouse", lever: "Lever", ashby: "Ashby", workday: "Workday" };
const RESUME = { DRAFT: "Tailored resume: draft, not approved", APPROVED: "Tailored resume: approved", REJECTED: "Tailored resume: not used" };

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
        <p className={muted}>{card.tailored ? RESUME[card.tailored] : "No tailored resume"}</p>
      </header>
      {card.prepared ? <PreparedDetails item={card.prepared} now={now} /> : null}
      {card.detail ? <p className="whitespace-pre-wrap break-words rounded-lg border border-zinc-200 p-3 text-sm dark:border-zinc-800">{card.detail}</p> : null}
      {/* Needs-you items come first in the panel; the AI-written section is tinted here. */}
      <div className="[&_section[aria-label^='AI']_ul]:border-amber-400 [&_section[aria-label^='AI']_ul]:bg-amber-50 dark:[&_section[aria-label^='AI']_ul]:bg-amber-950/30">
        <ReviewPanel report={card.report} awaiting={false} />
      </div>
    </div>
  );
}
