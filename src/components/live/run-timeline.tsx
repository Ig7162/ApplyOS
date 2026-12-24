"use client";

import { useState } from "react";
import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { handoffLabel } from "@/domain/handoff-labels";
import type { StepKind } from "@/domain/run-timeline";
import { formatDuration, groupTimeline, type TimelineEntry } from "@/domain/run-view";
import { useRunSteps } from "./run-steps";

const KIND: Readonly<Record<StepKind, { icon: string; label: string; tone: string }>> = {
  OPENED: { icon: "↗", label: "Opened the job page", tone: "bg-neutral-badge text-neutral-badge-ink" },
  PAGE: { icon: "▤", label: "Page", tone: "bg-neutral-badge text-neutral-badge-ink" },
  FIELD_FILLED: { icon: "✓", label: "Filled", tone: "bg-teal-badge text-teal-badge-ink" },
  AI_ANSWERED: { icon: "✦", label: "Answered by AI", tone: "bg-indigo-badge text-indigo-badge-ink" },
  RESUME_UPLOADED: { icon: "⇪", label: "Resume uploaded", tone: "bg-teal-badge text-teal-badge-ink" },
  WAITING_FOR_YOU: { icon: "!", label: "Waiting for you", tone: "bg-warn text-warn-ink" },
  RESUMED: { icon: "▶", label: "Resumed", tone: "bg-teal-badge text-teal-badge-ink" },
  SUBMITTED: { icon: "★", label: "Submitted", tone: "bg-indigo-badge text-indigo-badge-ink" },
  PARKED: { icon: "‖", label: "Saved as prepared", tone: "bg-neutral-badge text-neutral-badge-ink" },
  FAILED: { icon: "✕", label: "Failed", tone: "bg-danger text-danger-ink" },
};

function Row({ kind, at, children }: { kind: StepKind; at: number; children: React.ReactNode }) {
  return (
    <li className="flex gap-3 py-3">
      <span aria-hidden className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ${KIND[kind].tone}`}>{KIND[kind].icon}</span>
      <div className="min-w-0 flex-1 text-sm">{children}</div>
      <span className="shrink-0 text-xs text-muted">+{formatDuration(at)}</span>
    </li>
  );
}

/** Keeps the first link so a page refresh does not re-download the image; takes the newest one if that has expired. */
function Thumbnail({ url }: { url: string }) {
  const [src, setSrc] = useState(url);
  return (
    <a href={url} download className="mt-2 inline-block">
      {/* A private, short-lived link: the image optimizer must not fetch or cache it. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} onError={() => setSrc(url)} loading="lazy" alt="Screenshot of the form at this step (download)" className="h-32 w-48 rounded-[10px] border border-line object-cover object-top" />
    </a>
  );
}

function Entry({ entry, snapshots }: { entry: TimelineEntry; snapshots: Readonly<Record<number, string>> }) {
  if (entry.type === "fields") {
    const ai = entry.fields.filter((f) => f.kind === "AI_ANSWERED").length;
    return (
      <Row kind={entry.fields.length === 1 ? entry.fields[0]!.kind : "FIELD_FILLED"} at={entry.offsetMs}>
        <details>
          <summary className="min-h-8 cursor-pointer font-medium">
            {entry.fields.length === 1 ? (entry.fields[0]!.label ?? "1 field") : `${entry.fields.length} fields filled`}
            {ai > 0 ? <span className="text-muted"> · {ai} by AI</span> : null}
          </summary>
          <ul className="mt-1 flex flex-col gap-1 text-muted">
            {entry.fields.map((f) => (
              <li key={f.seq} className="break-words">{f.label ?? "Field"} · {KIND[f.kind].label}</li>
            ))}
          </ul>
        </details>
      </Row>
    );
  }
  const { step } = entry;
  const snapshot = snapshots[step.seq];
  return (
    <Row kind={step.kind} at={entry.offsetMs}>
      <p className="break-words font-medium">
        {KIND[step.kind].label}
        {step.label ? <span className="font-normal text-muted"> · {handoffLabel(step.label)}</span> : null}
      </p>
      {step.kind === "WAITING_FOR_YOU" ? (
        <p className="text-muted">{entry.waitedMs === null ? "Still waiting" : `Waited ${formatDuration(entry.waitedMs)}`}</p>
      ) : null}
      {snapshot ? <Thumbnail url={snapshot} /> : null}
    </Row>
  );
}

export function RunTimelinePanel() {
  const { steps, snapshots } = useRunSteps();
  if (steps.length === 0) {
    return <EmptyState title="No steps recorded.">Timelines start with runs made after this update.</EmptyState>;
  }
  const counts = steps.findLast((s) => s.counts)?.counts;
  return (
    <section aria-label="Timeline" className={`${cardClass} flex flex-col gap-3`}>
      <h2 className="text-lg font-semibold">Timeline</h2>
      {counts ? (
        <p className="text-sm text-muted">
          {counts.filled} filled by rules · {counts.ai} by AI · {counts.you ?? 0} by you · {counts.needsYou} need you · {counts.total} fields
        </p>
      ) : null}
      <ol className="flex flex-col divide-y divide-line">
        {groupTimeline(steps).map((entry) => <Entry key={entry.key} entry={entry} snapshots={snapshots} />)}
      </ol>
    </section>
  );
}
