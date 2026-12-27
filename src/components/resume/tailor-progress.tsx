"use client";

import { useActionState, useEffect, useState } from "react";
import { tailorResumeAction, type TailorActionState } from "@/app/resume-tailor/actions";
import { buttonClass, type ButtonVariant } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { NO_JOB_DESCRIPTION, STAGE_LABELS, TAILOR_STAGES, type TailorStage } from "@/domain/tailored-card-state";

/** The four steps of writing a draft, with the current one marked and the time so far. */
export function TailorProgress({ stage, startedMs }: { stage: TailorStage; startedMs: number | null }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = now !== null && startedMs !== null ? Math.max(0, Math.round((now - startedMs) / 1000)) : null;
  const current = TAILOR_STAGES.indexOf(stage);
  return (
    <div className="flex flex-col gap-2">
      <ol className="flex flex-wrap gap-2" aria-label="Progress">
        {TAILOR_STAGES.map((s, i) => (
          <li
            key={s}
            aria-current={i === current ? "step" : undefined}
            className={`rounded-full px-3 py-1 text-xs font-medium ${
              i === current ? "bg-teal-badge text-teal-badge-ink motion-safe:animate-pulse" : i < current ? "bg-soft text-link" : "bg-neutral-badge text-neutral-badge-ink"
            }`}
          >
            {i < current ? "✓ " : ""}
            {STAGE_LABELS[s]}
          </li>
        ))}
      </ol>
      <p className="text-sm text-muted">
        <span role="status">{STAGE_LABELS[stage]}…</span>
        {seconds !== null ? ` ${seconds}s` : ""}
        {seconds !== null && seconds >= 30 ? " · Taking longer than usual. You can leave this page; it keeps going." : ""}
      </p>
    </div>
  );
}

/** Starts a draft, with room to paste the job description the page could not give. */
export function WriteForm({ applicationId, label, variant, hasPosting }: { applicationId: string; label: string; variant: ButtonVariant; hasPosting: boolean }) {
  const [state, action, busy] = useActionState<TailorActionState, FormData>(tailorResumeAction.bind(null, applicationId), {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <label className="flex flex-col gap-1 text-sm">
        <span className={hasPosting ? "text-muted" : "font-medium"}>{hasPosting ? "Paste a different job description (optional)" : NO_JOB_DESCRIPTION}</span>
        <textarea name="posting" rows={hasPosting ? 3 : 6} className={fieldClass} />
      </label>
      <button type="submit" className={buttonClass(variant, "self-start max-sm:w-full")} disabled={busy}>
        {busy ? "Starting…" : label}
      </button>
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
    </form>
  );
}
