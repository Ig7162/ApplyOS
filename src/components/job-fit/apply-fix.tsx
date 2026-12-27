"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { applyFitFixAction, type FitRequest } from "@/app/job-fit/actions";
import { undoApplyAction } from "@/app/resume-tailor/actions";
import { OwnFact } from "@/components/resume/own-fact";
import { buttonClass } from "@/components/ui/button";
import type { Fix, FixKind } from "@/domain/job-fit-sim";
import type { FitDraft } from "@/lib/job-fit-load";

const DIRECT: readonly FixKind[] = ["move_bullet", "lead_with_number", "add_skill"];
const NEEDS_WORDS: readonly FixKind[] = ["record_number", "ask_number"];
const applicable = (kind: FixKind) => DIRECT.includes(kind) || NEEDS_WORDS.includes(kind);

/** "Apply it to the tailored resume", with undo. */
export function ApplyFix({ request, fix, draft }: { request: FitRequest; fix: Fix; draft?: FitDraft }) {
  const [busy, start] = useTransition();
  const [applied, setApplied] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const card = `/applications/${request.applicationId}/live#tailored-resume`;
  if (!draft) {
    return applicable(fix.kind) ? (
      <Link href={card} className="inline-flex min-h-11 items-center underline">
        Write a tailored resume first
      </Link>
    ) : null;
  }
  const mine = draft.fix;
  const apply = (words?: string) =>
    start(async () => {
      const result = await applyFitFixAction(request, draft.rowId, draft.version, words);
      setApplied(result.version ?? null);
      setMessage(result.error ?? "Applied to the tailored resume. Review and approve it.");
    });
  const undo = () =>
    start(async () => {
      const result = await undoApplyAction(request.applicationId, draft.rowId, applied!);
      setApplied(null);
      setMessage(result.error ?? "Undone.");
    });
  return (
    <div className="flex flex-col items-start gap-2">
      {mine.text !== fix.text ? <p>For your tailored resume: {mine.text}</p> : null}
      {applied !== null ? (
        <button type="button" className={buttonClass("ghost")} disabled={busy} onClick={undo}>
          Undo
        </button>
      ) : DIRECT.includes(mine.kind) ? (
        <button type="button" className={buttonClass("secondary")} disabled={busy} onClick={() => apply()}>
          Apply it to the tailored resume
        </button>
      ) : NEEDS_WORDS.includes(mine.kind) && mine.bullet ? (
        <OwnFact key={mine.bullet} question="What was the number?" example="cutting triage time by 30%" needsNumber initial={mine.impact} bullet={mine.bullet} disabled={busy} onApply={apply} />
      ) : mine.kind === "strengthen_bullet" ? (
        <Link href={card} className="inline-flex min-h-11 items-center underline">
          Rewrite it on the tailored resume
        </Link>
      ) : null}
      {message ? <p role="status">{message}</p> : null}
    </div>
  );
}
