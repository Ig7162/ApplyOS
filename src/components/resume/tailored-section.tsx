import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { loadDemo } from "@/db/demo-mode";
import { getAutoSubmitAttempt } from "@/db/submissions";
import { getLatestTailored, getTailoringState, getTailorSubject, listAutoTailored } from "@/db/tailored-resumes";
import { realPosting } from "@/domain/job-posting";
import { readGeneration, tailoredCardState } from "@/domain/tailored-card-state";
import { draftView } from "@/lib/tailor-view";
import { DemoTailoredCard } from "./demo-tailored-card";
import { TailoredCard } from "./tailored-card";

/** Server component. `userId` must come from verifySession() in the page that renders it. */
export async function TailoredResumeCard({ userId, applicationId }: { userId: string; applicationId: string }) {
  const app = await getOwnedLiveSummary(db, userId, applicationId);
  if (!app) return null;
  const [row, state, subject, auto, submit] = await Promise.all([
    getLatestTailored(db, userId, applicationId),
    getTailoringState(db, userId, applicationId),
    getTailorSubject(db, userId, applicationId),
    listAutoTailored(db, userId, [applicationId]),
    getAutoSubmitAttempt(db, applicationId),
  ]);
  const demo = await loadDemo(db, userId);
  if (demo.on) return <DemoTailoredCard draft={row && subject ? demo.mask(draftView(row, subject.source, subject.company)) : null} />;
  const value = state?.generation ?? null;
  const resumeUsed = state?.resumeUsed ?? null;
  const card = tailoredCardState({ status: app.status, failureCode: app.failureCode, resumeUsed, hasResume: row !== null, submitAttempted: submit !== null });
  return (
    <TailoredCard
      applicationId={applicationId}
      appStatus={app.status}
      card={card}
      generation={readGeneration(value, state?.updatedAt.getTime() ?? 0, new Date().getTime())}
      draft={row && subject ? draftView(row, subject.source, subject.company) : null}
      resumeUsed={resumeUsed}
      autoUsed={auto.has(applicationId)}
      fallback={resumeUsed === "ORIGINAL" && value?.startsWith("AUTO_") ? value.slice(5) : null}
      hasPosting={realPosting(state?.postingText, subject?.company ?? app.company) !== ""}
      job={{ company: subject?.company ?? app.company, role: subject?.role ?? app.role, url: subject?.jobUrl ?? "" }}
    />
  );
}
