/** Which column of the applications pipeline a row belongs to. Pure. */
export const PIPELINE_STAGES = ["queued", "running", "needs-you", "prepared", "submitted", "failed"] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const PIPELINE_LABELS: Readonly<Record<PipelineStage, string>> = {
  queued: "Queued",
  running: "Running",
  "needs-you": "Needs you",
  prepared: "Waiting for you",
  submitted: "Submitted",
  failed: "Failed",
};

export function pipelineStage(row: { status: "QUEUED" | "RUNNING" | "AWAITING_HUMAN" | "SUBMITTED" | "FAILED"; failureCode: string | null }): PipelineStage {
  switch (row.status) {
    case "QUEUED":
      return "queued";
    case "RUNNING":
      return "running";
    case "AWAITING_HUMAN":
      return "needs-you";
    case "SUBMITTED":
      return "submitted";
    case "FAILED":
      // A parked attempt is stored as FAILED but is never shown as a failure.
      return row.failureCode === "PREPARED" ? "prepared" : "failed";
  }
}

export function countStages(rows: readonly Parameters<typeof pipelineStage>[0][]): Record<PipelineStage, number> {
  const counts = { queued: 0, running: 0, "needs-you": 0, prepared: 0, submitted: 0, failed: 0 };
  for (const row of rows) counts[pipelineStage(row)] += 1;
  return counts;
}

/** The three buckets the applications page lists. */
export const PIPELINE_GROUPS = ["needs-you", "in-progress", "done"] as const;
export type PipelineGroup = (typeof PIPELINE_GROUPS)[number];

export const GROUP_LABELS: Readonly<Record<PipelineGroup, string>> = {
  "needs-you": "Waiting for you",
  "in-progress": "In progress",
  done: "Done",
};

export const groupOf = (stage: PipelineStage): PipelineGroup =>
  // A parked form is the user's turn as much as an open one.
  stage === "needs-you" || stage === "prepared" ? "needs-you" : stage === "submitted" || stage === "failed" ? "done" : "in-progress";
