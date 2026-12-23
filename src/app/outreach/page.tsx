import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { DraftCard } from "@/components/outreach/draft-card";
import { GenerateDraftForm } from "@/components/outreach/generate-form";
import { ManualDraftForm } from "@/components/outreach/manual-form";
import { ReviewNavLink } from "@/components/review/review-nav-link";
import { db } from "@/db";
import { listApplications } from "@/db/applications";
import { listOwnedOutreachDrafts } from "@/db/outreach-queries";
import { env } from "@/lib/env";
import { verifySession } from "@/lib/session";

async function OutreachContent() {
  const { userId } = await verifySession();
  const [drafts, applications] = await Promise.all([listOwnedOutreachDrafts(db, userId), listApplications(db, userId)]);
  const sendDelaySeconds = Math.round(env.OUTREACH_SEND_DELAY_MS / 1000);
  const inFlight = drafts.some((d) => d.status === "SENDING" || (d.status === "APPROVED" && d.channel === "EMAIL"));

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Outreach</h1>
        <nav className="flex gap-4">
          <ReviewNavLink />
          <Link href="/dashboard" className="text-sm underline">Dashboard</Link>
        </nav>
      </header>
      <AutoRefresh active={inFlight} />
      <GenerateDraftForm
        enabled={Boolean(env.ANTHROPIC_API_KEY)}
        fetchEnabled={env.JOB_POSTING_FETCH}
        applications={applications.map((a) => ({ id: a.id, label: `${a.role} at ${a.company}` }))}
      />
      <ManualDraftForm
        defaultOpen={!env.ANTHROPIC_API_KEY}
        applications={applications.map((a) => ({ id: a.id, label: `${a.role} at ${a.company}` }))}
      />
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Nothing is sent without your approval. Editing an approved draft clears the approval, so what goes out is always the version you approved.
      </p>
      {drafts.length === 0 ? (
        <p className="text-sm text-zinc-600 dark:text-zinc-400">No drafts yet.</p>
      ) : (
        <ul className="flex flex-col gap-4">
          {drafts.map((d) => (
            <DraftCard
              // Remount on any server-side change so local edit state never outlives the version it was based on.
              key={`${d.id}:${d.contentVersion}:${d.status}`}
              sendDelaySeconds={sendDelaySeconds}
              draft={{
                id: d.id,
                channel: d.channel,
                status: d.status,
                recruiterName: d.recruiterName,
                recruiterEmail: d.recruiterEmail,
                recruiterLinkedinUrl: d.recruiterLinkedinUrl,
                subject: d.subject,
                generatedMessage: d.generatedMessage,
                editedMessage: d.editedMessage,
                contentVersion: d.contentVersion,
                failureReason: d.failureReason,
                company: d.company,
                role: d.role,
              }}
            />
          ))}
        </ul>
      )}
    </main>
  );
}

export default function OutreachPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <OutreachContent />
    </Suspense>
  );
}
