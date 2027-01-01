"use client";

import { useActionState } from "react";
import { addResumeAction, removeResumeAction, type ProfileFormState } from "@/app/profile/actions";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { MAX_EXTRA_RESUMES, RESUME_LABEL_MAX } from "@/domain/resume-pick";

/** More resumes for different kinds of job. Which one goes where is picked per job, and shown there. */
export function OtherResumes({ resumes }: { resumes: readonly { id: string; label: string }[] }) {
  const [state, action, pending] = useActionState<ProfileFormState, FormData>(addResumeAction, {});
  return (
    <FeatureCard collapsible title="Other resumes" status={resumes.length === 0 ? "For a different kind of job" : resumes.map((r) => r.label).join(", ")}>
      <p className="text-sm text-muted">For each job, ApplyOS takes the one with more of the technologies in the post. You can change it there.</p>
      {resumes.length > 0 ? (
        <ul className="divide-y divide-line text-sm">
          {resumes.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-2">
              <span className="min-w-0 flex-1 break-words">{r.label}</span>
              <a href={`/api/profile/resume-file?id=${r.id}`} className="tap text-link underline">Download</a>
              <form action={removeResumeAction}>
                <input type="hidden" name="id" value={r.id} />
                <ConfirmButton message={`Remove "${r.label}"? This cannot be undone.`} className="tap text-danger-ink underline">Remove</ConfirmButton>
              </form>
            </li>
          ))}
        </ul>
      ) : null}
      {resumes.length < MAX_EXTRA_RESUMES ? (
        <form action={action} className="flex flex-col gap-3 text-sm">
          <label className="flex flex-col gap-1">
            Name
            <input name="label" required maxLength={RESUME_LABEL_MAX} placeholder="Data roles" className={fieldClass} />
          </label>
          <input type="file" name="resume" required aria-label="Another resume file" accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document" className="min-h-11 max-w-full" />
          <Button type="submit" variant="secondary" disabled={pending} className="sm:self-start">{pending ? "Adding…" : "Add resume"}</Button>
          {state.error ? <p role="alert" className="text-danger-ink">{state.error}</p> : null}
        </form>
      ) : null}
    </FeatureCard>
  );
}
