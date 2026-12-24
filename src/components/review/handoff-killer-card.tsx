import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { db } from "@/db";
import { loadTopQuestions } from "@/db/handoff-killer";
import { fixableOnce, stoppedApplications } from "@/domain/handoff-killer";
import { reportKeyring } from "@/lib/report-keyring";

/** "Top questions stopping your runs". Nothing when there is nothing to fix. `userId` must come from verifySession(). */
export async function HandoffKillerCard({ userId }: { userId: string }) {
  const questions = fixableOnce(await loadTopQuestions(db, userId, reportKeyring()));
  if (questions.length === 0) return null;
  const apps = stoppedApplications(questions);
  return (
    <FeatureCard
      title="Top questions stopping your runs"
      status={`${questions.length === 1 ? "1 question" : `${questions.length} questions`} stopped ${apps === 1 ? "1 application" : `${apps} applications`} in the last 30 days.`}
      action={<Link href="/review/questions" className={buttonClass("secondary")}>Answer them once</Link>}
    >
      <details className="text-sm">
        <summary className="tap cursor-pointer text-link underline">Show the top questions</summary>
        <ul className="mt-2 flex flex-col gap-1">
          {questions.slice(0, 3).map((q) => (
            <li key={q.key}>{q.label} <span className="text-muted">({q.applicationIds.length})</span></li>
          ))}
        </ul>
      </details>
    </FeatureCard>
  );
}
