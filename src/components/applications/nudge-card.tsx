import { NudgeForm } from "@/components/applications/nudge-form";
import { cardClass } from "@/components/ui/card";
import { db } from "@/db";
import { getOfferLeverage } from "@/db/outcomes";

/** With an offer deadline open: the other applications worth asking to move faster. */
export async function NudgeCard({ userId }: { userId: string }) {
  const { offers, candidates } = await getOfferLeverage(db, userId);
  const [soonest] = offers;
  if (!soonest || candidates.length === 0) return null;
  const when = soonest.daysLeft === 0 ? "today" : soonest.daysLeft === 1 ? "in 1 day" : `in ${soonest.daysLeft} days`;
  return (
    <section id="nudge" aria-labelledby="nudge-title" className={`${cardClass} flex flex-col gap-3 text-sm`}>
      <h2 id="nudge-title" className="text-lg font-semibold">Offer deadline {when}</h2>
      <p className="text-muted">You can ask these to move faster. Each makes a draft that says only that you have a deadline. Nothing is sent without your approval.</p>
      <ul className="flex flex-col gap-2">
        {candidates.map((c) => (
          <li key={c.applicationId} className="border-t border-line pt-2">
            <p className="font-medium">{c.role} <span className="text-muted">· {c.company}{c.interviewing ? " · interviewing" : ""}</span></p>
            <NudgeForm applicationId={c.applicationId} />
          </li>
        ))}
      </ul>
    </section>
  );
}
