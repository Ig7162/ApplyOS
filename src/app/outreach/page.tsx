import { Badge, badgeVariantFor, type BadgeStatus } from "@/components/ui/badge";
import { buttonClass } from "@/components/ui/button";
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
import type { OutreachStatus } from "@/db/schema";
import { env } from "@/lib/env";
import { verifySession } from "@/lib/session";

const STATUS: Readonly<Record<OutreachStatus, [BadgeStatus, string]>> = {
  DRAFT: ["DRAFT", "Needs review"],
  APPROVED: ["APPROVED", "Approved"],
  SENDING: ["RUNNING", "Sending"],
  SENT: ["SUBMITTED", "Sent"],
  REJECTED: ["REJECTED", "Rejected"],
  FAILED: ["FAILED", "Failed"],
};

async function OutreachContent() {
  const { userId } = await verifySession();
  const [found, applications] = await Promise.all([listOwnedOutreachDrafts(db, userId), listApplications(db, userId)]);
  const demo = await loadDemo(db, userId);
  const drafts = found.map((d) => demoOutreach(demo, d));
  const sendDelaySeconds = Math.round(env.OUTREACH_SEND_DELAY_MS / 1000);
  const inFlight = drafts.some((d) => d.status === "SENDING" || (d.status === "APPROVED" && d.channel === "EMAIL"));

  const options = applications.map((a) => ({ id: a.id, label: `${a.role} at ${a.company}` }));

  return (
    <main className={pageClass}>
      <PageHeader title="Outreach" subtitle="Nothing is sent without your approval." />
      <AutoRefresh active={inFlight} />
      <details open={drafts.length === 0}>
        <summary className={buttonClass("primary", "cursor-pointer list-none max-sm:w-full [&::-webkit-details-marker]:hidden")}>New message</summary>
        <div className="mt-3 flex flex-col gap-3">
          <GenerateDraftForm
            enabled={Boolean(env.ANTHROPIC_API_KEY)}
            fetchEnabled={env.JOB_POSTING_FETCH}
            defaultOpen={drafts.length === 0 && Boolean(env.ANTHROPIC_API_KEY)}
            applications={options}
          />
          <ManualDraftForm defaultOpen={!env.ANTHROPIC_API_KEY && drafts.length === 0} applications={options} />
        </div>
      </details>
      {drafts.length === 0 ? (
        <EmptyState title="No messages yet.">Write one to a recruiter. It stays a draft until you approve it.</EmptyState>
      ) : (
        <ul className="divide-y divide-line rounded-xl border border-line bg-card px-4">
          {drafts.map((d) => {
            const [status, label] = STATUS[d.status];
            const edited = d.editedMessage !== null && d.editedMessage !== d.generatedMessage;
            return (
              <li key={d.id}>
                <details>
                  <summary className="flex min-h-14 cursor-pointer items-center gap-3 py-2">
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">
                        {d.recruiterName}
                        {d.role && d.company ? <span className="font-normal text-muted"> · {d.role} at {d.company}</span> : null}
                      </span>
                      <span className="block truncate text-[0.8125rem] text-muted">
                        {d.channel === "EMAIL" ? "Email" : "LinkedIn"}
                        {edited ? " · edited" : ""} · {d.subject ?? d.editedMessage ?? d.generatedMessage}
                      </span>
                    </span>
                    <Badge variant={badgeVariantFor(status)}>{label}</Badge>
                  </summary>
                  <DraftCard
                    // Remount on any server-side change so local edit state never outlives the version it was based on.
                    key={`${d.contentVersion}:${d.status}`}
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
                </details>
              </li>
            );
          })}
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
