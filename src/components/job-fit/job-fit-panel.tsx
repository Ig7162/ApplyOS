import Link from "next/link";
import { db } from "@/db";
import { loadDemo } from "@/db/demo-mode";
import { runJobFit } from "@/lib/job-fit-load";
import { TopGapLink } from "@/components/skills/top-gap-link";
import { FeatureCard } from "@/components/ui/feature-card";
import { fitSummary, JobFitReport } from "./report";

/** For the live page. `userId` must come from verifySession(). */
export async function JobFitPanel({ userId, applicationId }: { userId: string; applicationId: string }) {
  const outcome = await runJobFit(db, userId, { applicationId }, new Date());
  const demo = await loadDemo(db, userId);
  return (
    <FeatureCard
      collapsible
      title="Job fit"
      status={outcome.ok && outcome.variants[0] ? fitSummary(outcome.variants[0].sim) : "Not available yet"}
    >
      {outcome.ok ? (
        // No "Apply it" in demo mode: it changes the tailored resume from text that is not what is on screen.
        demo.on ? <JobFitReport variants={demo.mask(outcome.variants)} project={demo.mask(outcome.project)} /> : <JobFitReport variants={outcome.variants} request={{ applicationId, title: "", posting: "" }} draft={outcome.draft} project={outcome.project} />
      ) : (
        <p className="text-sm text-muted">
          {outcome.reason === "no_profile" ? "Add your resume details on your profile to see this." : "No job description was captured for this application."}{" "}
          <Link href="/job-fit" className="underline">
            Paste a posting instead
          </Link>
          .
        </p>
      )}
      {outcome.ok && outcome.company ? (
        <Link href={{ pathname: "/skills", query: { application: applicationId, company: outcome.company }, hash: "company" }} className="inline-flex min-h-11 items-center text-sm underline">
          Make a project for {outcome.company}
        </Link>
      ) : null}
      <TopGapLink userId={userId} />
    </FeatureCard>
  );
}
