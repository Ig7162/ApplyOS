"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { getInlineFixStateAction, submitInlineFixAction } from "@/app/applications/[id]/live/inline-fix-actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { InlineFix } from "@/domain/inline-fix";
import { SaveOffer, saveToProfile } from "./save-offer";

export const FAILED_NOTE = "Couldn't fill — do it in the browser";
export const BUSY_NOTE = "You're typing in the browser — try again in a moment";
const POLLS = 20;

export const CHANGE_FAILED_NOTE = "Couldn't change it — check this field in the browser";

/** The input for one answer: the field's own kind, and its option list where it has one. */
export function FixControl({ fix, label, values, onChange, disabled }: {
  fix: InlineFix;
  label: string;
  values: string[];
  onChange: (values: string[]) => void;
  disabled: boolean;
}) {
  const shared = { "aria-label": label, className: fieldClass, disabled, required: true } as const;
  if (fix.input === "textarea") {
    return <textarea {...shared} rows={4} maxLength={2000} value={values[0] ?? ""} onChange={(e) => onChange([e.target.value])} />;
  }
  if (fix.input === "select") {
    return (
      <select {...shared} value={values[0] ?? ""} onChange={(e) => onChange([e.target.value])}>
        <option value="">Choose…</option>
        {fix.options.map((o, i) => (
          <option key={`${i}-${o}`} value={o}>{o}</option>
        ))}
      </select>
    );
  }
  if (fix.input === "checklist") {
    return (
      <fieldset className="flex flex-col" disabled={disabled}>
        <legend className="sr-only">{label}</legend>
        {fix.options.map((o, i) => (
          <label key={`${i}-${o}`} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={values.includes(o)} onChange={(e) => onChange(e.target.checked ? [...values, o] : values.filter((v) => v !== o))} />
            {o}
          </label>
        ))}
      </fieldset>
    );
  }
  return (
    <input
      {...shared}
      type={fix.input}
      maxLength={2000}
      {...(fix.input === "url" ? { pattern: "https://.+", placeholder: "https://", title: "A link starting with https://" } : {})}
      value={values[0] ?? ""}
      onChange={(e) => onChange([e.target.value])}
    />
  );
}

/** The answer box for one "Needs you" field, or for changing an answer (`change`, starting from `initial`). */
export function InlineFixForm({ applicationId, label, fix, prepared, last, initial, change = false, onDone, primary = false, save }: {
  applicationId: string;
  label: string;
  fix: InlineFix;
  prepared: boolean;
  last?: "FAILED" | "BUSY";
  initial?: string[];
  change?: boolean;
  onDone?: () => void;
  /** The main action of the card it sits in. */
  primary?: boolean;
  /** This answer has a place in the profile. */
  save?: { gap: boolean } | undefined;
}) {
  const router = useRouter();
  const [values, setValues] = useState<string[]>(initial ?? []);
  const [sending, setSending] = useState(false);
  const [remember, setRemember] = useState(false);
  const [unsaved, setUnsaved] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const failedNote = change ? CHANGE_FAILED_NOTE : FAILED_NOTE;
  const shown = note ?? (last === "FAILED" ? failedNote : last === "BUSY" ? BUSY_NOTE : null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setNote(null);
    try {
      const sent = await submitInlineFixAction(applicationId, label, values);
      if (!sent.ok) return setNote(sent.error);
      setUnsaved(remember ? await saveToProfile(applicationId, label, values) : null);
      if (!sent.saved) {
        let state: Awaited<ReturnType<typeof getInlineFixStateAction>> = "PENDING";
        for (let i = 0; i < POLLS && state === "PENDING"; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          state = await getInlineFixStateAction(applicationId, label, sent.at);
        }
        if (state === "FILLED") onDone?.();
        setNote(state === "FAILED" ? failedNote : state === "BUSY" ? BUSY_NOTE : state === "PENDING" ? "No answer yet — check the form in the browser." : null);
      }
      else onDone?.();
      router.refresh();
    } catch {
      setNote("Something went wrong. Try again.");
    } finally {
      setSending(false);
    }
  }

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <FixControl fix={fix} label={label} values={values} onChange={setValues} disabled={sending} />
      {save ? <SaveOffer checked={remember} onChange={setRemember} gap={save.gap} disabled={sending} /> : null}
      <Button type="submit" variant={primary ? "primary" : "secondary"} disabled={sending || !values.some((v) => v.trim() !== "")} className="self-start">
        {sending ? (prepared ? "Saving…" : "Filling…") : prepared ? "Save answer" : change ? "Change it" : "Fill it in"}
      </Button>
      {shown ? <p role="alert" className="text-sm text-danger-ink">{shown}</p> : null}
      {unsaved ? <p role="alert" className="text-sm text-warn-ink">{unsaved}</p> : null}
    </form>
  );
}

/** "Change" on an answered field: opens the same input. */
export function ChangeAnswer(props: { applicationId: string; label: string; fix: InlineFix; prepared: boolean; last?: "FAILED" | "BUSY"; initial: string[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="ghost" aria-expanded={open} aria-label={`${open ? "Cancel changing" : "Change"} ${props.label}`} onClick={() => setOpen(!open)}>
        {open ? "Cancel" : "Change"}
      </Button>
      {open ? (
        <div className="self-stretch">
          <InlineFixForm {...props} change onDone={() => setOpen(false)} />
        </div>
      ) : props.last ? (
        <p role="alert" className="text-sm text-danger-ink">{props.last === "BUSY" ? BUSY_NOTE : CHANGE_FAILED_NOTE}</p>
      ) : null}
    </div>
  );
}
