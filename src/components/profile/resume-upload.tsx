"use client";

import { useActionState } from "react";
import { deleteResumeAction, uploadResumeAction, type ProfileFormState } from "@/app/profile/actions";
import { Button, buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { ConfirmButton } from "@/components/ui/confirm-button";

export function ResumeUpload({ hasProfile, resumeUrl }: { hasProfile: boolean; resumeUrl: string | null }) {
  const [state, action, pending] = useActionState<ProfileFormState, FormData>(uploadResumeAction, {});
  return (
    <section id="resume-file" aria-labelledby="base-resume-title" className={`${cardClass} flex flex-col gap-3`}>
      <h2 id="base-resume-title" className="text-base font-semibold">Resume file</h2>
      {!hasProfile ? <p className="text-sm text-muted">Save your profile first, then upload a resume.</p> : null}
      {resumeUrl ? (
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <a href={resumeUrl} className={buttonClass("secondary")}>Download current resume</a>
          <form action={deleteResumeAction}>
            <ConfirmButton message="Remove the uploaded resume file? This cannot be undone." className={buttonClass("danger")}>Remove</ConfirmButton>
          </form>
        </div>
      ) : null}
      <form action={action} className="flex flex-wrap items-center gap-3">
        <input
          type="file"
          name="resume"
          accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          disabled={!hasProfile}
          required
          aria-label="Resume file"
          className="min-h-11 max-w-full text-sm"
        />
        <Button type="submit" variant="secondary" disabled={!hasProfile || pending}>
          {pending ? "Uploading…" : resumeUrl ? "Replace" : "Upload"}
        </Button>
      </form>
      {state.error ? <p role="alert" className="text-sm text-danger-ink">{state.error}</p> : null}
      {state.ok ? <p role="status" className="text-sm text-link">Resume uploaded.</p> : null}
      <p className="text-xs text-muted">PDF or DOCX, up to 5 MB. Stored privately; download links expire after 5 minutes.</p>
    </section>
  );
}
