import { OutcomeMenu } from "@/components/applications/outcome-menu";
import { cardClass } from "@/components/ui/card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { listOutcomes, type Outcome } from "@/db/outcomes";
import { currentStage, OUTCOME_LABELS } from "@/domain/outcomes";

/** "Status: Offer · decide by 2027-01-08", or null when nothing is recorded. */
export function outcomeSummary(list: readonly Outcome[]): string | null {
  const stage = currentStage(list.map((o) => o.stage));
  if (!stage) return null;
  const row = list.find((o) => o.stage === stage)!;
  return [`Status: ${OUTCOME_LABELS[stage]}`, row.offerDeadline ? `decide by ${row.offerDeadline}` : "", row.note ?? ""].filter(Boolean).join(" · ");
}

/** For a single application's page. The caller shows it only once the application is submitted. */
export async function OutcomeSection({ userId, applicationId }: { userId: string; applicationId: string }) {
  const list = (await listOutcomes(db, userId, [applicationId])).get(applicationId) ?? [];
  return (
    <section aria-label="Status" className={cardClass}>
      <OutcomeMenu applicationId={applicationId} summary={(await loadDemo(db, userId)).mask(outcomeSummary(list))} />
    </section>
  );
}
