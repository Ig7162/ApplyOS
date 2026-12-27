"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { BulletApply } from "@/app/resume-tailor/actions";
import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { BulletCheck } from "@/domain/claim-verification";
import { isBypassable, type ClaimRef, type LintIssue } from "@/domain/resume-lint";
import type { TailoredBullet } from "@/domain/resume-tailor";
import { lintChip } from "@/domain/lint-copy";
import { diffWords, type DiffPart } from "@/domain/word-diff";
import type { Proposal } from "@/lib/rewrite-proposals";
import { claimRef, KeepClaim } from "./confirm-claims";
import { OwnFact } from "./own-fact";
import { VerifiedChip } from "./verification";

const small = (pressed = false) =>
  `inline-flex min-h-11 items-center rounded-[10px] border px-3 text-sm disabled:opacity-60 ${pressed ? "border-primary bg-soft font-semibold text-link" : "border-line-strong bg-card text-secondary-ink"}`;

export function Chips({ issues, onKeep, disabled, fix, suggestions = false }: {
  issues: LintIssue[];
  /** An automatically used resume: warnings are optional ideas, not problems. */
  suggestions?: boolean;
  onKeep?: (claim: ClaimRef) => void;
  disabled?: boolean;
  /** The "Apply it" control of a finding that has one. */
  fix?: (issue: LintIssue) => ReactNode;
}) {
  if (issues.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1">
      {issues.map((issue, i) => {
        const chip = lintChip(issue);
        const error = chip.severity === "error";
        const ref = isBypassable(issue) ? claimRef(issue) : null;
        return (
          <li key={i} className="text-xs">
            <details open={error}>
              <summary className="flex min-h-11 cursor-pointer list-none items-center">
                <span className={`rounded-full px-2.5 py-1 font-medium ${error ? "bg-danger text-danger-ink" : suggestions ? "bg-neutral-badge text-neutral-badge-ink" : "bg-warn text-warn-ink"}`}>
                  {error ? "Blocks approval: " : suggestions ? "Suggestion: " : ""}
                  {chip.label}
                </span>
              </summary>
              <p className="pt-1 text-muted">{chip.detail}</p>
            </details>
            {ref && onKeep ? <KeepClaim message={issue.message} disabled={disabled} onConfirm={() => onKeep(ref)} /> : null}
            {fix?.(issue)}
          </li>
        );
      })}
    </ul>
  );
}

export function Highlighted({ parts, added }: { parts: DiffPart[]; added: boolean }) {
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>
          {i > 0 ? " " : ""}
          {p.changed ? (
            <mark className={`rounded-sm px-0.5 ${added ? "bg-teal-badge text-teal-badge-ink" : "bg-neutral-badge text-neutral-badge-ink"}`}>{p.text}</mark>
          ) : (
            p.text
          )}
        </span>
      ))}
    </>
  );
}

/** A textarea as tall as its text. */
function GrowingTextarea({ value, onChange }: { value: string; onChange(value: string): void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight + 2}px`;
    };
    fit();
    // A narrower box (rotating a phone) wraps onto more lines.
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [value]);
  return <textarea ref={ref} value={value} rows={2} maxLength={600} aria-label="Edit bullet" autoFocus className={`${fieldClass} resize-none overflow-hidden`} onChange={(e) => onChange(e.target.value)} />;
}

export interface BulletActions {
  edit(at: string, text: string): void;
  rewrite(at: string): void;
  remove(at: string): void;
  resolve(at: string, accept: boolean): void;
  keep(claim: ClaimRef): void;
  apply(change: BulletApply): void;
}

/** One bullet: the original beside what will be printed, with its findings right under it. */
export function BulletRow({ at, bullet, check, pending, issues, proposal, busy, actions, hidden = false, suggestions = false }: {
  suggestions?: boolean;
  /** Folded away as unchanged; stays mounted. */
  hidden?: boolean;
  at: string;
  bullet: TailoredBullet;
  check: BulletCheck | undefined;
  /** Typed and not saved yet. */
  pending: string | undefined;
  issues: LintIssue[];
  proposal: Proposal | undefined;
  busy: boolean;
  actions: BulletActions;
}) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const text = pending ?? bullet.text;
  const diff = diffWords(bullet.original, text);
  const isOriginal = text === bullet.original;
  const writing = proposal?.status === "PENDING";
  return (
    <li id={`bullet-${at}`} hidden={hidden} tabIndex={-1} className="flex scroll-mt-4 flex-col gap-2 border-t border-line pt-3">
      <div className="grid gap-3 sm:grid-cols-2 sm:gap-4">
        <div className="border-l-2 border-line pl-3 sm:border-0 sm:pl-0">
          <p className="text-xs font-semibold text-muted">Original</p>
          <p className="text-sm text-muted">
            <Highlighted parts={diff.before} added={false} />
          </p>
        </div>
        <div>
          <p className="text-xs font-semibold text-muted">On your resume</p>
          {editing ? (
            <GrowingTextarea value={text} onChange={(v) => actions.edit(at, v)} />
          ) : (
            <p className="text-sm">
              <Highlighted parts={diff.after} added />
            </p>
          )}
          {!editing && isOriginal && bullet.restored ? (
            <p className="pt-1 text-xs text-muted">Kept your original wording: the rewrite did not pass the checks.</p>
          ) : !editing && isOriginal && bullet.dropped ? (
            <p className="pt-1 text-xs text-warn-ink">Kept your wording: the rewrite dropped {bullet.dropped.join(", ")}.</p>
          ) : !editing && isOriginal ? (
            <p className="pt-1 text-xs text-muted">
              {bullet.modelText === bullet.original ? "The AI kept your wording." : "Unchanged. You chose your original wording."}
              {bullet.modelText === bullet.original ? (
                <button type="button" className={`${small()} ml-2`} disabled={busy || writing || pending !== undefined} onClick={() => actions.rewrite(at)}>
                  Unchanged — rewrite this bullet
                </button>
              ) : null}
            </p>
          ) : null}
          {editing && text.trim() === "" ? <p className="text-xs text-warn-ink">An empty bullet is not saved. Use Remove to drop it.</p> : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        <div role="group" aria-label="Which wording to use" className="flex gap-1">
          <button type="button" className={small(!isOriginal)} aria-pressed={!isOriginal} disabled={busy || bullet.modelText === bullet.original} onClick={() => actions.edit(at, bullet.modelText)}>
            Tailored
          </button>
          <button type="button" className={small(isOriginal)} aria-pressed={isOriginal} disabled={busy || bullet.original.length > 600} onClick={() => actions.edit(at, bullet.original)}>
            Original
          </button>
        </div>
        <button type="button" className={small(editing)} aria-pressed={editing} onClick={() => setEditing(!editing)}>
          {editing ? "Done" : "Edit"}
        </button>
        <button type="button" className={small()} disabled={busy || writing || pending !== undefined} onClick={() => actions.rewrite(at)}>
          {writing ? "Rewriting…" : "Rewrite this bullet"}
        </button>
        {removing ? (
          <>
            <button type="button" className={buttonClass("danger")} disabled={busy} onClick={() => actions.remove(at)}>
              Remove it
            </button>
            <button type="button" className={small()} onClick={() => setRemoving(false)}>
              Cancel
            </button>
          </>
        ) : (
          <button type="button" className={buttonClass("ghost")} disabled={busy} onClick={() => setRemoving(true)}>
            Remove
          </button>
        )}
      </div>
      <VerifiedChip check={check} saving={pending !== undefined} />
      <Chips
        suggestions={suggestions}
        issues={issues}
        onKeep={actions.keep}
        disabled={busy || pending !== undefined}
        fix={(issue) => {
          const off = busy || writing || pending !== undefined;
          if (issue.code === "missing_metric") return <OwnFact question="What was the number?" example="cutting triage time by 30%" needsNumber disabled={off} bullet={text} onApply={(words) => actions.apply({ kind: "append", at, text: words })} />;
          if (issue.code === "missing_tech") return <OwnFact question="Which tool did you use?" example="using Python" disabled={off} bullet={text} onApply={(words) => actions.apply({ kind: "append", at, text: words })} />;
          if (issue.code === "weak_verb") return <button type="button" className={small()} disabled={off} onClick={() => actions.rewrite(at)}>Rewrite this bullet</button>;
          if (issue.code === "dropped_number") return <button type="button" className={small()} disabled={off} onClick={() => actions.apply({ kind: "original", at })}>Apply it: use your wording</button>;
          return null;
        }}
      />
      {proposal?.status === "READY" && proposal.text ? (
        <div role="status" className="flex flex-col gap-2 rounded-[10px] border border-line-strong bg-soft p-3">
          <p className="text-xs font-semibold">Suggested rewrite (checked against your data)</p>
          <p className="text-sm">
            <Highlighted parts={diffWords(text, proposal.text).after} added />
          </p>
          <div className="flex gap-2">
            <button type="button" className={small(true)} disabled={busy} onClick={() => actions.resolve(at, true)}>
              Apply it
            </button>
            <button type="button" className={small()} disabled={busy} onClick={() => actions.resolve(at, false)}>
              Keep mine
            </button>
          </div>
        </div>
      ) : null}
      {proposal?.status === "FAILED" ? <p role="alert" className="text-sm text-warn-ink">{proposal.reason}</p> : null}
    </li>
  );
}
