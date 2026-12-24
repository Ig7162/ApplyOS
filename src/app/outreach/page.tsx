import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { AutoRefresh } from "@/components/outreach/auto-refresh";
import { DraftCard } from "@/components/outreach/draft-card";
import { GenerateDraftForm } from "@/components/outreach/generate-form";
import { ManualDraftForm } from "@/components/outreach/manual-form";
import { db } from "@/db";
import { listApplications } from "@/db/applications";
import { demoOutreach, loadDemo } from "@/db/demo-mode";
import { listOwnedOutreachDrafts } from "@/db/outreach-queries";
import { env } from "@/lib/env";
import { verifySession } from "@/lib/session";

async function OutreachContent() {
  const { userId } = await verifySession();
  const [found, applications] = await Promise.all([listOwnedOutreachDrafts(db, userId), listApplications(db, userId)]);
  const demo = await loadDemo(db, userId);
  const drafts = found.map((d) => demoOutreach(demo, d));
  const sendDelaySeconds = Math.round(env.OUTREACH_SEND_DELAY_MS / 1000);
  const inFlight = drafts.some((d) => d.status === "SENDING" || (d.status === "APPROVED" && d.channel === "EMAIL"));

  return (
    <main className={pageClass}>
      <PageHeader title="Outreach" subtitle="Nothing is sent without your approval." />
      <AutoRefresh active={inFlight} />
      <GenerateDraftForm
        enabled={Boolean(env.ANTHROPIC_API_KEY)}
        fetchEnabled={env.JOB_POSTING_FETCH}
        defaultOpen={drafts.length === 0 && Boolean(env.ANTHROPIC_API_KEY)}
        applications={applications.map((a) => ({ id: a.id, label: `${a.role} at ${a.company}` }))}
      />
      <ManualDraftForm
        defaultOpen={!env.ANTHROPIC_API_KEY && drafts.length === 0}
        applications={applications.map((a) => ({ id: a.id, label: `${a.role} at ${a.company}` }))}
      />
      {drafts.length > 0 ? <p className="text-sm text-muted">Editing an approved draft clears its approval.</p> : null}
      {drafts.length === 0 ? (
        <EmptyState title="No drafts yet." />
      ) : (
        <ul className="flex flex-col gap-4">
          {drafts.map((d) => (
            <DraftCard
              // Remount on any server-side change so local edit state never outlives the version it was based on.
              key={`${d.id}:${d.contentVersion}:${d.status}`}
              sendDelaySeconds={sendDelaySeconds}
              readOnly={demo.on}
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
