import { HandoffGroups } from "@/components/review/handoff-groups";
import { db } from "@/db";
import { loadHandoffGroups } from "@/db/handoff-groups";
import { loadTopQuestions } from "@/db/handoff-killer";
import { fixableOnce, stoppedApplications } from "@/domain/handoff-killer";
import { reportKeyring } from "@/lib/report-keyring";

/** The two "answer it once" entry points as one collapsed line. `userId` must come from verifySession(). */
export async function AnswerOnce({ userId }: { userId: string }) {
  const [groups, all] = await Promise.all([
    loadHandoffGroups(db, userId, reportKeyring()),
    loadTopQuestions(db, userId, reportKeyring()),
  ]);
  const questions = fixableOnce(all);
  return (
    <HandoffGroups
      banner
      groups={groups.map(({ key, label, input, options, members }) => ({
        key, label, input, options,
        members: members.map(({ applicationId, company }) => ({ applicationId, company })),
      }))}
      top={questions.length === 0 ? null : {
        questions: questions.length,
        applications: stoppedApplications(questions),
        labels: questions.slice(0, 3).map((q) => q.label),
      }}
    />
  );
}
