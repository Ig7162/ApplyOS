import Link from "next/link";
import { db } from "@/db";
import { runJobFit } from "@/lib/job-fit-load";
import { TopGapLink } from "@/components/skills/top-gap-link";
import { JobFitReport } from "./report";

/** For the live page. `userId` must come from verifySession(). */
export async function JobFitPanel({ userId, applicationId }: { userId: string; applicationId: string }) {
  const outcome = await runJobFit(db, userId, { applicationId }, new Date());
  return (
    <section aria-labelledby="job-fit" className="flex flex-col gap-3">
      <h2 id="job-fit" className="text-lg font-semibold">Job fit</h2>
      {outcome.ok ? (
        <JobFitReport variants={outcome.variants} request={{ applicationId, title: "", posting: "" }} draft={outcome.draft} />
      ) : (
        <p className="text-sm text-muted">
          {outcome.reason === "no_profile" ? "Add your resume details on your profile to see this." : "No job description was captured for this application."}{" "}
          <Link href="/job-fit" className="underline">
            Paste a posting instead
          </Link>
          .
        </p>
      )}
      <TopGapLink userId={userId} />
    </section>
  );
}
