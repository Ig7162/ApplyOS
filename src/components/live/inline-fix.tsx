"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { getInlineFixStateAction, submitInlineFixAction } from "@/app/applications/[id]/live/inline-fix-actions";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import type { InlineFix } from "@/domain/inline-fix";

export const FAILED_NOTE = "Couldn't fill — do it in the browser";
export const BUSY_NOTE = "You're typing in the browser — try again in a moment";
const POLLS = 20;

/** The answer box for one "Needs you" field. */
export function InlineFixForm({ applicationId, label, fix, prepared, last }: { applicationId: string; label: string; fix: InlineFix; prepared: boolean; last?: "FAILED" | "BUSY" }) {
  const router = useRouter();
  const [values, setValues] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const shown = note ?? (last === "FAILED" ? FAILED_NOTE : last === "BUSY" ? BUSY_NOTE : null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setNote(null);
    try {
      const sent = await submitInlineFixAction(applicationId, label, values);
      if (!sent.ok) return setNote(sent.error);
      if (!sent.saved) {
        let state: Awaited<ReturnType<typeof getInlineFixStateAction>> = "PENDING";
        for (let i = 0; i < POLLS && state === "PENDING"; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 1000));
          state = await getInlineFixStateAction(applicationId, label, sent.at);
        }
        setNote(state === "FAILED" ? FAILED_NOTE : state === "BUSY" ? BUSY_NOTE : state === "PENDING" ? "No answer yet — check the form in the browser." : null);
      }
      router.refresh();
    } catch {
      setNote("Something went wrong. Try again.");
    } finally {
      setSending(false);
    }
  }

  const shared = { "aria-label": label, className: fieldClass, disabled: sending, required: true } as const;
  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      {fix.input === "textarea" ? (
        <textarea {...shared} rows={4} maxLength={2000} value={values[0] ?? ""} onChange={(e) => setValues([e.target.value])} />
      ) : fix.input !== "select" && fix.input !== "checklist" ? (
        <input
          {...shared}
          type={fix.input}
          maxLength={2000}
          {...(fix.input === "url" ? { pattern: "https://.+", placeholder: "https://", title: "A link starting with https://" } : {})}
          value={values[0] ?? ""}
          onChange={(e) => setValues([e.target.value])}
        />
      ) : fix.input === "select" ? (
        <select {...shared} value={values[0] ?? ""} onChange={(e) => setValues([e.target.value])}>
          <option value="">Choose…</option>
          {fix.options.map((o, i) => (
            <option key={`${i}-${o}`} value={o}>{o}</option>
          ))}
        </select>
      ) : (
        <fieldset className="flex flex-col" disabled={sending}>
          <legend className="sr-only">{label}</legend>
          {fix.options.map((o, i) => (
            <label key={`${i}-${o}`} className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={values.includes(o)} onChange={(e) => setValues(e.target.checked ? [...values, o] : values.filter((v) => v !== o))} />
              {o}
            </label>
          ))}
        </fieldset>
      )}
      <Button type="submit" disabled={sending || !values.some((v) => v.trim() !== "")} className="self-start">
        {sending ? (prepared ? "Saving…" : "Filling…") : prepared ? "Save answer" : "Fill it in"}
      </Button>
      {shown ? <p role="alert" className="text-sm text-danger-ink">{shown}</p> : null}
    </form>
  );
}
