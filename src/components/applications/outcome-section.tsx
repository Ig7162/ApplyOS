import { OutcomeMenu } from "@/components/applications/outcome-menu";
import { cardClass } from "@/components/ui/card";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { listOutcomes, type Outcome } from "@/db/outcomes";
import { getOvernightSettings } from "@/db/overnight-settings";
import { currentStage, OUTCOME_LABELS } from "@/domain/outcomes";

/** "Status: Offer · decide by 2027-01-08", or null when nothing is recorded. */
export function outcomeSummary(list: readonly Outcome[], timeZone = "America/New_York"): string | null {
  const stage = currentStage(list.map((o) => o.stage));
  if (!stage) return null;
  const row = list.find((o) => o.stage === stage)!;
  const when = row.interviewAt?.toLocaleString("en-US", { timeZone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  return [`Status: ${OUTCOME_LABELS[stage]}`, when ?? "", row.offerDeadline ? `decide by ${row.offerDeadline}` : "", row.note ?? ""].filter(Boolean).join(" · ");
}

/** The dates of this application that can go in a calendar. A closed application has none. */
export function calendarEvents(list: readonly Outcome[]): ("interview" | "offer")[] {
  const stage = currentStage(list.map((o) => o.stage));
  if (stage !== "INTERVIEW" && stage !== "OFFER") return [];
  return [
    ...(stage === "INTERVIEW" && list.some((o) => o.interviewAt) ? ["interview" as const] : []),
    ...(list.some((o) => o.offerDeadline) ? ["offer" as const] : []),
  ];
}

/** For a single application's page. The caller shows it only once the application is submitted. */
export async function OutcomeSection({ userId, applicationId }: { userId: string; applicationId: string }) {
  const list = (await listOutcomes(db, userId, [applicationId])).get(applicationId) ?? [];
  const demo = await loadDemo(db, userId);
  const { timeZone } = await getOvernightSettings(db, userId);
  return (
    <section aria-label="Status" className={cardClass}>
      <OutcomeMenu applicationId={applicationId} summary={demo.mask(outcomeSummary(list, timeZone))} calendar={demo.on ? [] : calendarEvents(list)} />
    </section>
  );
}
