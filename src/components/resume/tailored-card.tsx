"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { FeatureCard } from "@/components/ui/feature-card";
import type { ApplicationStatus } from "@/db/schema";
import { NO_JOB_DESCRIPTION, PHASE_LABELS, stateLine, tailorFailureMessage, tailorPhase, type CardState, type Generation, type TailorPhase } from "@/domain/tailored-card-state";
import type { Proposal } from "@/lib/rewrite-proposals";
import type { TailorStatus } from "@/lib/tailor-status";
import type { DraftView } from "@/lib/tailor-view";
import { DraftReview } from "./draft-review";
import { TailorProgress, WriteForm } from "./tailor-progress";
import { useDraft } from "./use-draft";
import { useTailorStatus } from "./use-tailor-status";

const BADGE: Record<TailorPhase, BadgeVariant> = {
  not_started: "prepared",
  writing: "active",
  failed: "failed",
  ready: "needs-you",
  approved: "active",
  swapped: "active",
  original: "prepared",
  submitted: "submitted",
};

export interface TailoredCardProps {
  applicationId: string;
  appStatus: ApplicationStatus;
  card: CardState;
  generation: Generation;
  draft: DraftView | null;
  resumeUsed: string | null;
  autoUsed: boolean;
  /** Why an automatic run used the normal resume. */
  fallback: string | null;
  /** The posting this resume is aimed at. */
  job: { company: string; role: string; url: string };
  /** A real job description is stored for this application. */
  hasPosting: boolean;
}

function JobContext({ job, draft, hasPosting }: { job: TailoredCardProps["job"]; draft: DraftView | null; hasPosting: boolean }) {
  const targets = draft ? [...draft.panel.used, ...draft.panel.usable.map((k) => k.keyword)] : [];
  return (
    <div className="flex flex-col gap-1 rounded-[10px] bg-soft px-3 py-2 text-sm">
      <p>
        For <span className="font-semibold">{job.role}</span> at <span className="font-semibold">{job.company}</span>
        {/^https?:\/\//i.test(job.url) ? (
          <>
            {" · "}
            <a className="text-link underline" href={job.url} target="_blank" rel="noopener noreferrer">Job posting</a>
          </>
        ) : null}
      </p>
      {!hasPosting ? (
        <p className="text-warn-ink">{NO_JOB_DESCRIPTION}</p>
      ) : draft ? (
        <p className="text-muted">{targets.length > 0 ? `Targets: ${targets.join(", ")}` : "No keywords from the job description matched your data."}</p>
      ) : null}
    </div>
  );
}

export function TailoredCard(props: TailoredCardProps) {
  const { applicationId, appStatus, card, resumeUsed } = props;
  const router = useRouter();
  const [generation, setGeneration] = useState(props.generation);
  const [fromServer, setFromServer] = useState(props.generation);
  // A new server render wins over what was last polled.
  if (JSON.stringify(fromServer) !== JSON.stringify(props.generation)) {
    setFromServer(props.generation);
    setGeneration(props.generation);
  }
  const [proposals, setProposals] = useState<Record<string, Proposal>>({});
  const setProposal = (at: string, proposal: Proposal | null) =>
    setProposals((now) => {
      const next = { ...now };
      if (proposal) next[at] = proposal;
      else delete next[at];
      return next;
    });
  const editor = useDraft(applicationId, props.draft, proposals, setProposal);
  const draft = editor?.draft ?? null;
  const phase = tailorPhase({ generation, draft: draft?.status ?? null, card: card.kind, resumeUsed });

  const waiting = Object.keys(proposals).filter((k) => proposals[k]?.status === "PENDING");
  const interval = generation.kind === "working" || waiting.length > 0 ? 1000 : resumeUsed === "SWAPPING" && appStatus === "AWAITING_HUMAN" ? 1500 : appStatus === "RUNNING" ? 5000 : null;
  useTailorStatus(applicationId, interval, waiting, (status: TailorStatus) => {
    setGeneration(status.generation);
    for (const [at, proposal] of Object.entries(status.proposals)) setProposal(at, proposal);
    // The draft, the run or the form moved on: fetch the page's own data again.
    const finished = generation.kind === "working" && status.generation.kind !== "working";
    const newer = status.rowId !== (draft?.rowId ?? null) || (!editor?.unsaved && status.version !== null && draft !== null && status.version > draft.version);
    if (finished || newer || status.appStatus !== appStatus || status.resumeUsed !== resumeUsed) router.refresh();
  });

  const failed = generation.kind === "failed" ? generation.code : null;
  const kept = draft ? [...draft.content.experience, ...draft.content.projects].flatMap((e) => e.bullets).filter((b) => (b.restored || b.dropped) && b.text === b.original).length : 0;

  return (
    <FeatureCard
      collapsible
      // Collapsed unless there is something to watch or a failure; the badge says when it waits for approval.
      defaultOpen={phase === "failed" || phase === "writing"}
      id="tailored-resume"
      title="Tailored resume"
      badge={<Badge variant={BADGE[phase]}>{PHASE_LABELS[phase]}</Badge>}
      status={<span role="status">{stateLine({ phase, card, status: appStatus, resumeUsed, autoUsed: props.autoUsed, fallback: props.fallback, kept })}</span>}
    >
      <JobContext job={props.job} draft={draft} hasPosting={props.hasPosting} />
      {phase !== "writing" && failed ? <p role="alert" className="text-sm font-medium text-danger-ink">{tailorFailureMessage(failed)}</p> : null}

      {generation.kind === "working" && phase === "writing" ? (
        <>
          <TailorProgress stage={generation.stage} startedMs={generation.startedMs} />
          {draft ? <p className="text-sm text-muted">{draft.status === "APPROVED" ? "Your approved version stays in use until you approve the new one." : "The new draft replaces the one you had."}</p> : null}
        </>
      ) : null}

      {phase === "not_started" || phase === "failed" ? (
        <WriteForm applicationId={applicationId} label={phase === "failed" ? "Try again" : "Tailor resume"} variant="primary" hasPosting={props.hasPosting} />
      ) : null}

      {editor && draft && phase !== "writing" ? (
        <DraftReview key={draft.rowId} applicationId={applicationId} appStatus={appStatus} card={card} phase={phase} editor={editor} swapPending={resumeUsed === "SWAPPING" || resumeUsed === "SWAP_WAITING"} />
      ) : null}
      {draft && phase !== "writing" && phase !== "submitted" ? (
        <WriteForm applicationId={applicationId} label={failed ? "Try again" : "Write a new draft"} variant="secondary" hasPosting={props.hasPosting} />
      ) : null}
    </FeatureCard>
  );
}
