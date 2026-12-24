import Link from "next/link";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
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
    <section aria-labelledby="top-questions-title" className={`${cardClass} flex flex-col gap-3`}>
      <h2 id="top-questions-title" className="text-lg font-semibold">Top questions stopping your runs</h2>
      <p className="text-sm text-muted">
        {questions.length === 1 ? "1 question" : `${questions.length} questions`} stopped {apps === 1 ? "1 application" : `${apps} applications`} in the last 30 days.
      </p>
      <ul className="flex flex-col gap-1 text-sm">
        {questions.slice(0, 3).map((q) => (
          <li key={q.key}>{q.label} <span className="text-muted">({q.applicationIds.length})</span></li>
        ))}
      </ul>
      <Link href="/review/questions" className={`${buttonClass("primary")} self-start`}>Answer them once</Link>
    </section>
  );
}
