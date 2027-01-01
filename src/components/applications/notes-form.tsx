"use client";

import { useActionState } from "react";
import { saveNotesAction, type NotesFormState } from "@/app/applications/notes-actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { submitKeeping } from "@/components/ui/settings-form";
import { NOTE_MAX } from "@/domain/notes";

export function NotesForm({ applicationId, note, tags }: { applicationId: string; note: string; tags: string }) {
  const [state, action, pending] = useActionState<NotesFormState, FormData>(saveNotesAction, {});
  return (
    <form onSubmit={submitKeeping(action)} className="flex flex-col gap-3 text-sm">
      <input type="hidden" name="applicationId" value={applicationId} />
      <label className="flex flex-col gap-1">
        Note
        <textarea name="note" rows={4} maxLength={NOTE_MAX} defaultValue={note} className={fieldClass} />
      </label>
      <label className="flex flex-col gap-1">
        Tags, separated by commas
        <input type="text" name="tags" defaultValue={tags} className={fieldClass} />
      </label>
      <Button type="submit" variant="secondary" disabled={pending} className="sm:self-start">{pending ? "Saving…" : "Save note"}</Button>
      {state.message ? <p role="status" className="text-muted">{state.message}</p> : null}
      {state.error ? <p role="alert" className="text-danger-ink">{state.error}</p> : null}
    </form>
  );
}
