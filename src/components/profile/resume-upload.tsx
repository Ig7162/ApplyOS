"use client";

import { useActionState } from "react";
import { deleteResumeAction, uploadResumeAction, type ProfileFormState } from "@/app/profile/actions";

export function ResumeUpload({ hasProfile, resumeUrl }: { hasProfile: boolean; resumeUrl: string | null }) {
  const [state, action, pending] = useActionState<ProfileFormState, FormData>(uploadResumeAction, {});
  return (
    <section className="flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <h2 className="text-lg font-medium">Base resume</h2>
      {!hasProfile ? <p className="text-sm text-zinc-600 dark:text-zinc-400">Save your profile first, then upload a resume.</p> : null}
      {resumeUrl ? (
        <div className="flex items-center gap-4 text-sm">
          <a href={resumeUrl} className="underline">Download current resume</a>
          <form action={deleteResumeAction}>
            <button type="submit" className="text-red-600 underline">Remove</button>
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
          className="text-sm"
        />
        <button
          type="submit"
          disabled={!hasProfile || pending}
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60 dark:bg-zinc-50 dark:text-black"
        >
          {pending ? "Uploading…" : resumeUrl ? "Replace" : "Upload"}
        </button>
      </form>
      {state.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : null}
      {state.ok ? <p role="status" className="text-sm text-green-700">Resume uploaded.</p> : null}
      <p className="text-xs text-zinc-500">PDF or DOCX, up to 5 MB. Stored privately; download links expire after 5 minutes.</p>
    </section>
  );
}
