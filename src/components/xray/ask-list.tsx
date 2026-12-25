"use client";

import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { answerXrayAction } from "@/app/review/xray/actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import type { InlineFix } from "@/domain/inline-fix";

export interface AskView {
  key: string;
  label: string;
  input: InlineFix["input"];
  options: string[];
  company?: string;
  seenBefore: boolean;
  jobs: string[];
}

const plural = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`;

/** Choices this short are big buttons rather than a menu. */
const BUTTON_CHOICES = 6;

function AskForm({ question: q, demo, onSaved }: { question: AskView; demo: boolean; onSaved: (unblocked: number) => void }) {
  const [values, setValues] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSending(true);
    setError(null);
    try {
      const sent = await answerXrayAction(q.key, values);
      if (sent.ok) onSaved(sent.unblocked);
      else setError(sent.error);
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setSending(false);
    }
  }

  const shared = { "aria-label": q.label, className: `${fieldClass} min-h-11 w-full`, disabled: sending, required: true } as const;
  const buttons = q.input === "checklist" || (q.input === "select" && q.options.length <= BUTTON_CHOICES);
  return (
    <form onSubmit={submit} className={`${cardClass} flex flex-col gap-3`}>
      <div>
        <p className="break-words font-medium">{q.label}</p>
        <p className="text-sm text-muted">
          Unblocks {plural(q.jobs.length, "job")}: {q.jobs.join(", ")}
          {q.seenBefore ? " · seen on an earlier form" : ""}
        </p>
        {q.company ? <p className="text-sm text-muted">About {q.company} only</p> : null}
      </div>
      {demo ? (
        <p className="text-sm text-muted">Answering is off in demo mode.</p>
      ) : (
        <>
          {buttons ? (
            <fieldset className="flex flex-col gap-2" disabled={sending}>
              <legend className="sr-only">{q.label}</legend>
              {q.options.map((o, i) => (
                <label key={`${i}-${o}`} className="flex min-h-11 items-center gap-3 rounded-lg border border-line px-3 py-2 has-[:checked]:border-line-strong has-[:checked]:bg-inset">
                  <input
                    type={q.input === "checklist" ? "checkbox" : "radio"}
                    name={q.key}
                    checked={values.includes(o)}
                    onChange={(e) => setValues(q.input !== "checklist" ? [o] : e.target.checked ? [...values, o] : values.filter((v) => v !== o))}
                  />
                  <span className="break-words">{o}</span>
                </label>
              ))}
            </fieldset>
          ) : q.input === "select" ? (
            <select {...shared} value={values[0] ?? ""} onChange={(e) => setValues([e.target.value])}>
              <option value="">Choose…</option>
              {q.options.map((o, i) => (
                <option key={`${i}-${o}`} value={o}>{o}</option>
              ))}
            </select>
          ) : q.input === "textarea" ? (
            <textarea {...shared} rows={3} maxLength={200} value={values[0] ?? ""} onChange={(e) => setValues([e.target.value])} />
          ) : (
            <input
              {...shared}
              type={q.input === "checklist" ? "text" : q.input}
              maxLength={200}
              {...(q.input === "url" ? { pattern: "https://.+", placeholder: "https://", title: "A link starting with https://" } : {})}
              value={values[0] ?? ""}
              onChange={(e) => setValues([e.target.value])}
            />
          )}
          <Button type="submit" variant="primary" disabled={sending || !values.some((v) => v.trim() !== "")} className="min-h-11 max-sm:w-full sm:self-start">
            {sending ? "Saving…" : "Save"}
          </Button>
        </>
      )}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </form>
  );
}

/** One question after another; each is saved on its own, and the list is recomputed on the server. */
export function AskList({ questions, demo }: { questions: AskView[]; demo: boolean }) {
  const router = useRouter();
  const [saved, setSaved] = useState<{ keys: string[]; unblocked: number }>({ keys: [], unblocked: 0 });
  const open = questions.filter((q) => !saved.keys.includes(q.key));
  return (
    <div className="flex flex-col gap-3">
      <p role="status" className="text-sm text-link">
        {saved.keys.length > 0 ? `Saved.${saved.unblocked > 0 ? ` ${plural(saved.unblocked, "job")} started on their way.` : ""}` : ""}
      </p>
      {open.map((q) => (
        <AskForm
          key={q.key}
          question={q}
          demo={demo}
          onSaved={(unblocked) => {
            setSaved((s) => ({ keys: [...s.keys, q.key], unblocked: s.unblocked + unblocked }));
            router.refresh();
          }}
        />
      ))}
    </div>
  );
}
