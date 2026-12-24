"use client";

import { buttonClass } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { useActionState, useContext, useState } from "react";
import { reviewTailoredAction, runWithTailoredAction, tailorResumeAction, type TailorActionState } from "@/app/resume-tailor/actions";
import type { LintIssue, LintReport } from "@/domain/resume-lint";
import { approveBlockedReason } from "@/domain/approve-gate";
import type { TailoredBullet, TailoredResume } from "@/domain/resume-tailor";
import type { CardState } from "@/domain/tailored-card-state";
import { PreviewedContext } from "./pdf-preview";

const button = buttonClass("secondary");
const field = fieldClass;
const muted = "text-xs text-muted";

function Status({ state }: { state: TailorActionState }) {
  if (state.error) return <p role="alert" className="text-sm text-danger-ink">{state.error}</p>;
  return state.message ? <p role="status" className="text-sm text-link">{state.message}</p> : null;
}

function Flags({ issues }: { issues: LintIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs">
      {issues.map((i, n) => (
        <li key={n} className={i.severity === "error" ? "font-medium text-danger-ink" : "text-warn-ink"}>{i.message}</li>
      ))}
    </ul>
  );
}

export function TailorButton({ applicationId, again, pending }: { applicationId: string; again: boolean; pending: boolean }) {
  const [state, action, busy] = useActionState(tailorResumeAction.bind(null, applicationId), {});
  return (
    <form action={action} className="flex flex-col gap-2">
      <details>
        <summary className={muted}>Paste the job description (optional)</summary>
        <textarea name="posting" rows={6} aria-label="Job description" className={field} />
      </details>
      <button type="submit" className={`${button} self-start`} disabled={busy}>
        {pending || again ? "Tailor again" : "Tailor resume"}
      </button>
      <Status state={state} />
    </form>
  );
}

export function TailoredReview({ applicationId, rowId, status, content, lint, awaiting = false, card }: { applicationId: string; rowId: string; status: "DRAFT" | "APPROVED" | "REJECTED"; content: TailoredResume; lint: LintReport; awaiting?: boolean; card?: CardState }) {
  const [state, action, busy] = useActionState(reviewTailoredAction.bind(null, applicationId, rowId), {});
  const at = (key: string) => lint.issues.filter((i) => i.at === key);
  const previewed = useContext(PreviewedContext);
  const [unsaved, setUnsaved] = useState(false);
  const [runState, runAction, running] = useActionState(runWithTailoredAction.bind(null, applicationId, rowId), {});
  const again = card?.kind === "reopen" ? "Reopen with tailored resume" : card?.kind === "retry" ? "Retry with tailored resume" : null;
  const blocked = approveBlockedReason({ status, previewed, unsaved });
  const general = lint.issues.filter((i) => i.at === undefined || i.at === "skills");

  const bullet = (entryId: string, b: TailoredBullet) => {
    const key = `${entryId}:${b.source}`;
    return (
      <div key={key} className="grid gap-2 md:grid-cols-2">
        <p className="text-sm text-muted">{b.original}</p>
        <div className="flex flex-col gap-1">
          <textarea name={`edit:${key}`} defaultValue={b.text} rows={3} aria-label="Tailored bullet" className={field} />
          <Flags issues={at(key)} />
        </div>
      </div>
    );
  };

  return (
    <form
      action={action}
      // Only the resume's own fields count as edits, not the "I checked" box.
      onChange={(e) => {
        if ((e.target as Element).getAttribute("name")?.startsWith("edit:")) setUnsaved(true);
      }}
      className="flex flex-col gap-4"
    >
      <div className="hidden grid-cols-2 gap-2 text-xs font-semibold md:grid">
        <span>Original</span>
        <span>Tailored (edit freely; empty a box to drop the bullet)</span>
      </div>
      {content.summary ? (
        <div className="flex flex-col gap-1">
          <h3 className="text-sm font-semibold">Summary</h3>
          <textarea name="edit:summary" defaultValue={content.summary} rows={3} aria-label="Summary" className={field} />
          <Flags issues={at("summary")} />
        </div>
      ) : null}
      {content.experience.map((e) => (
        <div key={e.id} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{e.title}, {e.company} <span className={muted}>{e.dates}</span></h3>
          {e.bullets.map((b) => bullet(e.id, b))}
        </div>
      ))}
      {content.projects.map((p) => (
        <div key={p.id} className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{p.name}</h3>
          {p.bullets.map((b) => bullet(p.id, b))}
        </div>
      ))}
      <div className="flex flex-col gap-1 text-sm">
        <h3 className="text-sm font-semibold">Skills</h3>
        {content.skills.map((s) => (
          <p key={s.name}>{s.keywords.length > 0 ? `${s.name}: ${s.keywords.join(", ")}` : s.name}</p>
        ))}
      </div>
      <dl className="flex flex-col gap-1 text-sm">
        {([["Keywords used", lint.keywords.used], ["In your data but not used", lint.keywords.unused], ["Missing keywords (not in your data, not added)", lint.keywords.missing]] as const).map(([label, list]) => (
          <div key={label}>
            <dt className="inline font-medium">{label}: </dt>
            <dd className="inline">{list.length > 0 ? list.join(", ") : "none"}</dd>
          </div>
        ))}
      </dl>
      <Flags issues={general} />
      <p className={muted}>{lint.wordCount} words</p>
      {again ? (
        <div className="flex flex-col gap-2">
          <input type="hidden" name="previewed" value={previewed ? "yes" : "no"} />
          {card?.kind === "retry" && card.mustConfirm ? (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <input type="checkbox" name="checkedNotSubmitted" value="yes" />
              I checked: it did not go through
            </label>
          ) : null}
          <button type="submit" formAction={runAction} className={buttonClass("primary", "self-start")} disabled={running || blocked !== null} aria-describedby={blocked ? `approve-hint-${rowId}` : undefined}>
            {again}
          </button>
          <Status state={runState} />
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" name="intent" value="approve" className={button} disabled={busy || blocked !== null} aria-describedby={blocked ? `approve-hint-${rowId}` : undefined}>{awaiting ? "Approve & swap onto the open form" : "Approve"}</button>
        <button type="submit" name="intent" value="save" className={button} disabled={busy}>Save and re-check</button>
        <button type="submit" name="intent" value="original" className={button} disabled={busy}>Use original</button>
      </div>
      {blocked ? <p id={`approve-hint-${rowId}`} className={muted}>{blocked}</p> : null}
      <Status state={state} />
    </form>
  );
}
