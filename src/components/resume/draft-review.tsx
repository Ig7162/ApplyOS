"use client";

import { useActionState, useState } from "react";
import { reviewTailoredAction, runWithTailoredAction, type TailorActionState } from "@/app/resume-tailor/actions";
import { buttonClass } from "@/components/ui/button";
import { approveBlockedReason } from "@/domain/approve-gate";
import { approveEffect, type CardState, type TailorPhase } from "@/domain/tailored-card-state";
import type { ApplicationStatus } from "@/db/schema";
import { isBypassable } from "@/domain/resume-lint";
import { BulletRow, Chips } from "./bullet-row";
import { ApproveAnyway } from "./confirm-claims";
import { KeywordPanel } from "./keyword-panel";
import type { DraftEditor } from "./use-draft";
import { ClaimSummary } from "./verification";

function Outcome({ state }: { state: TailorActionState }) {
  if (state.error) return <p role="alert" className="text-sm text-danger-ink">{state.error}</p>;
  return state.message ? <p role="status" className="text-sm text-link">{state.message}</p> : null;
}

/** Everything about one draft: bullets, keywords, the PDF, and the one next step. */
export function DraftReview({ applicationId, appStatus, card, phase, editor, swapPending }: {
  applicationId: string;
  appStatus: ApplicationStatus;
  card: CardState;
  phase: TailorPhase;
  editor: DraftEditor;
  /** A swap onto the open form is already on its way. */
  swapPending: boolean;
}) {
  const { draft, pending, proposals, busy, unsaved, error } = editor;
  const [reviewState, review, reviewing] = useActionState(reviewTailoredAction.bind(null, applicationId, draft.rowId), {});
  const [runState, runAgain, running] = useActionState(runWithTailoredAction.bind(null, applicationId, draft.rowId), {});
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState<number | null>(null);
  // Only changed or flagged bullets show at first. One that has shown stays shown, so it cannot vanish while edited.
  const [showAll, setShowAll] = useState(false);
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  // Seen means: the preview panel has shown this saved version. A later edit with the panel closed has not been seen.
  if (open && !unsaved && seen !== draft.version) setSeen(draft.version);
  const previewed = seen === draft.version;

  const { content, lint } = draft;
  const errors = lint.issues.filter((i) => i.severity === "error").length;
  const placeholders = lint.issues.filter((i) => i.code === "placeholder").length;
  const blocked = approveBlockedReason({ status: draft.status, previewed, unsaved, errors, placeholders });
  const bypassable = lint.issues.filter(isBypassable);
  // What still stops "Approve anyway": every error that cannot be confirmed, unsaved edits, an unseen preview.
  const anywayBlocked = approveBlockedReason({ status: draft.status, previewed, unsaved, errors: errors - bypassable.length, placeholders });
  const at = (key: string) => lint.issues.filter((i) => i.at === key);
  const general = lint.issues.filter((i) => i.at === undefined || i.at === "skills");
  const entries = [
    ...content.experience.map((e) => ({ id: e.id, title: `${e.title}, ${e.company}`, name: e.company, dates: e.dates, bullets: e.bullets })),
    ...content.projects.map((p) => ({ id: p.id, title: p.name, name: p.name, dates: "", bullets: p.bullets })),
  ];
  const labels = Object.fromEntries(entries.flatMap((e) => e.bullets.map((b, i) => [`${e.id}:${b.source}`, `${e.name}, bullet ${i + 1}: ${b.text.slice(0, 40)}…`])));
  const pages = lint.pages ?? (lint.issues.some((i) => i.code === "too_long" && i.message.includes("pages")) ? 2 : 1);
  const worthShowing = entries.flatMap((e) => e.bullets.flatMap((b) => {
    const key = `${e.id}:${b.source}`;
    return b.text !== b.original || b.restored || b.dropped || at(key).length > 0 || proposals[key] || pending[key] !== undefined ? [key] : [];
  }));
  if (worthShowing.some((k) => !shown.has(k))) setShown(new Set([...shown, ...worthShowing]));
  const hiddenCount = entries.reduce((n, e) => n + e.bullets.filter((b) => !shown.has(`${e.id}:${b.source}`)).length, 0);
  const kept = entries.flatMap((e) => e.bullets.filter((b) => (b.restored || b.dropped) && b.text === b.original).map((b) => `${e.id}:${b.source}`));
  const src = `/api/tailored-resumes/${draft.rowId}/preview?v=${draft.version}`;

  const approvable = phase === "ready" || phase === "original";
  const again = card.kind === "reopen" ? "Reopen with tailored resume" : card.kind === "retry" ? "Retry with tailored resume" : null;
  // Exactly one primary button: preview first, then the step that uses the resume.
  const needsPreview = approvable && !previewed;
  const approveLabel = card.kind === "swap" ? "Approve and swap onto the form" : phase === "original" ? "Use the tailored version" : "Approve";
  const hidden = (intent: string) => (
    <>
      <input type="hidden" name="intent" value={intent} />
      <input type="hidden" name="version" value={draft.version} />
    </>
  );
  const hint = `approve-hint-${draft.rowId}`;
  const showFirstError = () => {
    const first = lint.issues.find((i) => i.severity === "error")?.at;
    const target = document.getElementById(first && first !== "skills" ? `bullet-${first}` : `general-${draft.rowId}`);
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div className="flex flex-col gap-4">
      <ClaimSummary verification={draft.verification} rowId={draft.rowId} saving={unsaved} />
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className={`rounded-full px-2.5 py-1 font-medium ${pages > 1 ? "bg-warn text-warn-ink" : "bg-teal-badge text-teal-badge-ink"}`}>
          {pages > 1 ? `Runs to ${pages} pages` : "Fits on one page"}
        </span>
        <span className="text-muted">{lint.wordCount} words</span>
        {errors > 0 ? <span className="rounded-full bg-danger px-2.5 py-1 font-medium text-danger-ink">{errors} to fix or confirm before approving</span> : null}
        <span role="status" className="text-muted">{unsaved ? "Saving…" : "All changes saved"}</span>
        {draft.canUndo ? <button type="button" className={buttonClass("ghost")} disabled={unsaved} onClick={editor.undo}>Undo last apply</button> : null}
      </div>
      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-danger-ink">
          <p>{error}</p>
          <button type="button" className={buttonClass("secondary")} onClick={editor.retry}>Try again</button>
        </div>
      ) : null}
      {draft.autoApproved && kept.length > 0 ? (
        <div className="text-sm text-muted">
          <p>{kept.length} {kept.length === 1 ? "bullet" : "bullets"} kept your original wording:</p>
          <ul className="list-disc pl-5">
            {kept.map((k) => <li key={k}>{labels[k]}</li>)}
          </ul>
        </div>
      ) : null}
      <div id={`general-${draft.rowId}`} className="scroll-mt-4">
        <Chips suggestions={draft.autoApproved} issues={general} onKeep={editor.actions.keep} disabled={busy || unsaved} />
      </div>

      {entries.length === 0 ? <p className="text-sm text-muted">This draft has no experience or project bullets.</p> : null}
      {hiddenCount > 0 ? (
        <button type="button" className={buttonClass("ghost", "self-start")} aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? "Hide unchanged bullets" : `Show ${hiddenCount} unchanged ${hiddenCount === 1 ? "bullet" : "bullets"}`}
        </button>
      ) : null}
      {entries.map((e) => (
        <section key={e.id} hidden={!showAll && e.bullets.every((b) => !shown.has(`${e.id}:${b.source}`))} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">
            {e.title} <span className="font-normal text-muted">{e.dates}</span>
          </h3>
          <ul className="flex flex-col gap-3">
            {e.bullets.map((b) => {
              const key = `${e.id}:${b.source}`;
              return <BulletRow key={key} suggestions={draft.autoApproved} hidden={!showAll && !shown.has(key)} at={key} bullet={b} check={draft.verification.bullets[key]} pending={pending[key]} issues={at(key)} proposal={proposals[key]} busy={busy} actions={editor.actions} />;
            })}
          </ul>
        </section>
      ))}
      {content.skills.length > 0 ? (
        <section className="flex flex-col gap-1 border-t border-line pt-3 text-sm">
          <h3 className="font-semibold">Skills</h3>
          {content.skills.map((s) => (
            <p key={s.name}>{s.keywords.length > 0 ? `${s.name}: ${s.keywords.join(", ")}` : s.name}</p>
          ))}
        </section>
      ) : null}
      <div className="border-t border-line pt-3">
        <KeywordPanel panel={draft.panel} labels={labels} busy={busy || unsaved} onRewrite={editor.actions.rewriteWith} onAddSkill={editor.actions.addSkill} />
      </div>

      <div className="flex flex-col gap-2 border-t border-line pt-3">
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={buttonClass("secondary")} aria-expanded={open} onClick={() => setOpen(!open)}>
            {open ? "Close preview" : "Preview PDF"}
          </button>
          <a className={buttonClass("ghost")} href={src} target="_blank" rel="noopener noreferrer">Open PDF in new tab</a>
        </div>
        {open ? (
          <div id={`preview-${draft.rowId}`} className="relative">
            <iframe key={src} src={src} title="Resume PDF preview" className="h-[800px] w-full rounded-[10px] border border-line-strong bg-white max-sm:h-[60vh]" />
            {unsaved ? <p className="absolute inset-x-0 top-0 rounded-t-[10px] bg-warn px-3 py-2 text-center text-sm text-warn-ink">Updating after your edit…</p> : null}
          </div>
        ) : null}
      </div>

      {phase === "submitted" ? null : (
        <div className="flex flex-col gap-2">
          {approvable ? <p className="text-sm text-muted">{approveEffect(card.kind, appStatus)}</p> : null}
          {blocked && (approvable || again) ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <p id={hint} className="font-medium text-warn-ink">{blocked}</p>
              {!unsaved && errors > 0 ? (
                <button type="button" className={buttonClass("secondary")} onClick={showFirstError}>Show me</button>
              ) : !unsaved && !previewed ? (
                <button type="button" className={buttonClass(needsPreview ? "primary" : "secondary")} onClick={() => setOpen(true)}>Open preview</button>
              ) : null}
            </div>
          ) : null}
          {bypassable.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <ApproveAnyway action={review} version={draft.version} claims={bypassable} labels={labels} disabled={reviewing || busy || anywayBlocked !== null} />
              {anywayBlocked && anywayBlocked !== blocked ? <p className="text-warn-ink">{anywayBlocked}</p> : null}
            </div>
          ) : null}
          <div className="flex flex-wrap items-start gap-2">
            {again ? (
              <form action={runAgain} className="flex flex-col gap-2 max-sm:w-full">
                <input type="hidden" name="previewed" value={previewed ? "yes" : "no"} />
                <input type="hidden" name="version" value={draft.version} />
                {card.kind === "retry" && card.mustConfirm ? (
                  <label className="flex min-h-11 items-center gap-2 text-sm">
                    <input type="checkbox" name="checkedNotSubmitted" value="yes" />
                    I checked: it did not go through
                  </label>
                ) : null}
                <button type="submit" className={buttonClass(needsPreview ? "secondary" : "primary", "max-sm:w-full")} disabled={running || blocked !== null} aria-describedby={blocked ? hint : undefined}>
                  {again}
                </button>
              </form>
            ) : null}
            {approvable ? (
              <form action={review} className="max-sm:w-full">
                {hidden("approve")}
                <button type="submit" className={buttonClass(needsPreview || again ? "secondary" : "primary", "max-sm:w-full")} disabled={reviewing || blocked !== null} aria-describedby={blocked ? hint : undefined}>
                  {again ? "Approve only" : approveLabel}
                </button>
              </form>
            ) : null}
            {draft.autoApproved && draft.status === "APPROVED" && !swapPending ? (
              <form action={review} className="max-sm:w-full">
                {hidden("approve")}
                <button type="submit" className={buttonClass("secondary", "max-sm:w-full")} disabled={reviewing || blocked !== null || !previewed} title={previewed ? undefined : "Open the preview first"}>
                  I&apos;ve read it: approve
                </button>
              </form>
            ) : null}
            {phase === "approved" && card.kind === "swap" && !swapPending ? (
              <form action={review} className="max-sm:w-full">
                {hidden("approve")}
                <button type="submit" className={buttonClass("primary", "max-sm:w-full")} disabled={reviewing || blocked !== null}>Swap onto the open form</button>
              </form>
            ) : null}
            {phase === "original" ? null : (
              <form action={review}>
                {hidden("original")}
                <button type="submit" className={buttonClass("ghost")} disabled={reviewing}>Use original instead</button>
              </form>
            )}
          </div>
          <Outcome state={reviewState} />
          <Outcome state={runState} />
        </div>
      )}
    </div>
  );
}
