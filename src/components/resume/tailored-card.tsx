"use client";

import { useActionState, useContext, useState } from "react";
import { reviewTailoredAction, tailorResumeAction, type TailorActionState } from "@/app/resume-tailor/actions";
import type { LintIssue, LintReport } from "@/domain/resume-lint";
import { approveBlockedReason } from "@/domain/approve-gate";
import type { TailoredBullet, TailoredResume } from "@/domain/resume-tailor";
import { PreviewedContext } from "./pdf-preview";

const button = "rounded-md border border-zinc-300 px-3 py-1.5 text-sm font-medium disabled:opacity-50 dark:border-zinc-700";
const field = "w-full rounded-md border border-zinc-300 bg-transparent p-2 text-sm dark:border-zinc-700";
const muted = "text-xs text-zinc-500";

function Status({ state }: { state: TailorActionState }) {
  if (state.error) return <p role="alert" className="text-sm text-red-600">{state.error}</p>;
  return state.message ? <p role="status" className="text-sm text-green-700">{state.message}</p> : null;
}

function Flags({ issues }: { issues: LintIssue[] }) {
  if (issues.length === 0) return null;
  return (
    <ul className="flex flex-col gap-0.5 text-xs">
      {issues.map((i, n) => (
        <li key={n} className={i.severity === "error" ? "font-medium text-red-600" : "text-amber-700 dark:text-amber-400"}>{i.message}</li>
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

export function TailoredReview({ applicationId, rowId, status, content, lint, awaiting = false }: { applicationId: string; rowId: string; status: "DRAFT" | "APPROVED" | "REJECTED"; content: TailoredResume; lint: LintReport; awaiting?: boolean }) {
  const [state, action, busy] = useActionState(reviewTailoredAction.bind(null, applicationId, rowId), {});
  const at = (key: string) => lint.issues.filter((i) => i.at === key);
  const previewed = useContext(PreviewedContext);
  const [unsaved, setUnsaved] = useState(false);
  const blocked = approveBlockedReason({ status, previewed, unsaved });
  const general = lint.issues.filter((i) => i.at === undefined || i.at === "skills");

  const bullet = (entryId: string, b: TailoredBullet) => {
    const key = `${entryId}:${b.source}`;
    return (
      <div key={key} className="grid gap-2 md:grid-cols-2">
        <p className="text-sm text-zinc-500">{b.original}</p>
        <div className="flex flex-col gap-1">
          <textarea name={`edit:${key}`} defaultValue={b.text} rows={3} aria-label="Tailored bullet" className={field} />
          <Flags issues={at(key)} />
        </div>
      </div>
    );
  };

  return (
    <form action={action} onChange={() => setUnsaved(true)} className="flex flex-col gap-4">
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
      <div className="flex flex-wrap gap-2">
        <button type="submit" name="intent" value="approve" className={button} disabled={busy || blocked !== null} aria-describedby={blocked ? `approve-hint-${rowId}` : undefined}>{awaiting ? "Approve & put on this application" : "Approve"}</button>
        <button type="submit" name="intent" value="save" className={button} disabled={busy}>Save and re-check</button>
        <button type="submit" name="intent" value="original" className={button} disabled={busy}>Use original</button>
      </div>
      {blocked ? <p id={`approve-hint-${rowId}`} className={muted}>{blocked}</p> : null}
      <Status state={state} />
    </form>
  );
}
