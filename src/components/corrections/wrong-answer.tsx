"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useSyncExternalStore, type FormEvent } from "react";
import { fixOtherAnswersAction, peekSavedAnswerAction, reportWrongAnswerAction } from "@/app/applications/[id]/live/wrong-actions";
import { FixControl } from "@/components/live/inline-fix";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { correctionReasonSchema, REASON_WORDS, type CorrectionReason } from "@/domain/corrections";
import type { InlineFix } from "@/domain/inline-fix";
import type { WrongAnswer, WrongResult } from "@/lib/wrong-answer";

/**
 * The outcome lives outside the row: correcting an answer moves it to another group, which would drop the row's own
 * state together with the offer to fix the other forms.
 */
type Done = Extract<WrongResult, { ok: true }> & { label: string; answer: WrongAnswer };
const outcomes = new Map<string, Done>();
const listeners = new Set<() => void>();
function publish(applicationId: string, done: Done | null): void {
  if (done) outcomes.set(applicationId, done);
  else outcomes.delete(applicationId);
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

const FORM_WORDS: Record<Done["form"], string> = {
  filled: "Sent to the open form.",
  saved: "Saved. It goes in when you open the application.",
  cleared: "Taken off this application.",
  browser: "This form still holds the old answer: clear or change it in the browser.",
  unchanged: "",
};
const NEXT_WORDS: Record<Done["next"], string> = {
  source: "Your saved answer is updated.",
  ANSWER: "Next time this question gets your correction.",
  ASK: "Next time you will be asked this question.",
  BLANK: "Next time this question is left blank.",
};

/** One per panel: what the last correction did, and the other forms that hold the same answer. */
export function CorrectionNotice({ applicationId }: { applicationId: string }) {
  const router = useRouter();
  const done = useSyncExternalStore(subscribe, () => outcomes.get(applicationId) ?? null, () => null);
  const ref = useRef<HTMLDivElement>(null);
  const [fixing, setFixing] = useState(false);
  const [result, setResult] = useState<{ of: Done; text: string } | null>(null);
  useEffect(() => {
    if (done) ref.current?.scrollIntoView({ block: "nearest" });
  }, [done]);
  if (!done) return null;
  const blanked = done.answer.do !== "answer";
  const open = done.others.filter((o) => (blanked ? o.state === "prepared" : o.state !== "submitted"));
  const byHand = blanked ? done.others.filter((o) => o.state === "waiting") : [];
  const sent = done.others.filter((o) => o.state === "submitted");
  const said = result?.of === done ? result.text : null;

  async function fixThem() {
    if (!done?.was) return;
    setFixing(true);
    try {
      const out = await fixOtherAnswersAction({
        applicationId, label: done.label, kind: done.kind, was: done.was, answer: done.answer, ids: open.map((o) => o.applicationId).slice(0, 50),
      });
      setResult({ of: done, text: `Fixed ${out.fixed}.${out.failed.length > 0 ? ` Not changed: ${out.failed.join(", ")}.` : ""}` });
      router.refresh();
    } catch {
      setResult({ of: done, text: "Something went wrong. Try again." });
    } finally {
      setFixing(false);
    }
  }

  return (
    <div ref={ref} role="status" className="flex flex-col gap-2 rounded-lg bg-inset p-3 text-sm">
      <p className="break-words font-medium">{done.label}</p>
      <p>{[FORM_WORDS[done.form], NEXT_WORDS[done.next]].filter(Boolean).join(" ")}</p>
      {open.length > 0 ? (
        <>
          <p>{open.length === 1 ? "1 other open application has" : `${open.length} other open applications have`} the same answer:</p>
          <ul className="list-disc pl-5">{open.map((o) => <li key={o.applicationId}>{o.company} · {o.role}</li>)}</ul>
          {said ? <p>{said}</p> : (
            <Button disabled={fixing} className="self-start" onClick={() => void fixThem()}>
              {fixing ? "Fixing…" : `Fix ${open.length === 1 ? "it" : "these"} too`}
            </Button>
          )}
        </>
      ) : null}
      {byHand.length > 0 ? <p>Also open, to change in the browser: {byHand.map((o) => o.company).join(", ")}.</p> : null}
      {sent.length > 0 ? (
        <p>Already submitted with the old answer: {sent.length} ({sent.map((o) => o.company).join(", ")}). Those can&apos;t be changed.</p>
      ) : null}
      <Button variant="ghost" className="self-start" onClick={() => publish(applicationId, null)}>Close</Button>
    </div>
  );
}

/** "This is wrong" under one answer. Never offered in demo mode. `fix` null = no right answer can be typed here. */
export function WrongAnswerControl({ applicationId, label, fix, initial, reason: guess, open }: {
  applicationId: string;
  label: string;
  fix: InlineFix | null;
  initial: string[];
  reason: CorrectionReason;
  /** The form is waiting or prepared, so it is fixed now. */
  open: boolean;
}) {
  const [shown, setShown] = useState(false);
  const [choice, setChoice] = useState<WrongAnswer["do"]>(fix ? "answer" : "ask");
  const [values, setValues] = useState<string[]>(initial);
  const [reason, setReason] = useState<CorrectionReason>(guess);
  const [confirm, setConfirm] = useState<{ name: string; current: string } | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(updateSaved: boolean) {
    setSending(true);
    setError(null);
    const answer: WrongAnswer = choice === "answer" ? { do: "answer", values } : { do: choice };
    try {
      const result = await reportWrongAnswerAction({ applicationId, label, answer, reason, updateSaved });
      if (!result.ok) return setError(result.error);
      publish(applicationId, { ...result, label, answer });
      setShown(false);
      setConfirm(null);
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setSending(false);
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (choice !== "answer" || reason !== "OUT_OF_DATE") return send(false);
    setSending(true);
    const saved = await peekSavedAnswerAction(applicationId, label, values).catch(() => null);
    setSending(false);
    if (saved) setConfirm(saved);
    else await send(false);
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button variant="ghost" aria-expanded={shown} aria-label={`${shown ? "Cancel correcting" : "This is wrong:"} ${label}`} onClick={() => { setShown(!shown); setConfirm(null); }}>
        {shown ? "Cancel" : "This is wrong"}
      </Button>
      {shown ? (
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-2 self-stretch rounded-lg border border-line p-3 text-sm">
          <fieldset className="flex flex-col" disabled={sending}>
            <legend className="sr-only">What should it be?</legend>
            {([
              ...(fix ? [["answer", open ? "The right answer is" : "Next time, answer"] as const] : []),
              ["blank", "It should be blank"] as const,
              ["ask", "Ask me next time"] as const,
            ]).map(([id, words]) => (
              <label key={id} className="flex min-h-11 items-center gap-2">
                <input type="radio" name={`wrong-${label}`} checked={choice === id} onChange={() => { setChoice(id); setConfirm(null); }} />
                {words}
              </label>
            ))}
          </fieldset>
          {fix && choice === "answer" ? (
            <FixControl fix={fix} label={label} values={values} onChange={(v) => { setValues(v); setConfirm(null); }} disabled={sending} />
          ) : null}
          <label className="flex flex-col gap-1">
            <span className="text-muted">What was wrong?</span>
            <select className={fieldClass} value={reason} disabled={sending} onChange={(e) => { setReason(correctionReasonSchema.parse(e.target.value)); setConfirm(null); }}>
              {correctionReasonSchema.options.map((r) => <option key={r} value={r}>{REASON_WORDS[r]}</option>)}
            </select>
          </label>
          {confirm ? (
            <div className="flex flex-col gap-2">
              <p className="break-words">Update your saved {confirm.name}? <span className="text-muted">{confirm.current}</span> → <span className="font-medium">{values.join(", ")}</span></p>
              <div className="flex flex-wrap gap-2">
                <Button disabled={sending} onClick={() => void send(true)}>Update it</Button>
                <Button variant="ghost" disabled={sending} onClick={() => void send(false)}>Keep it, correct this question only</Button>
              </div>
            </div>
          ) : (
            <Button type="submit" className="self-start" disabled={sending || (choice === "answer" && !values.some((v) => v.trim() !== ""))}>
              {sending ? "Saving…" : "Correct it"}
            </Button>
          )}
          {error ? <p role="alert" className="text-danger-ink">{error}</p> : null}
        </form>
      ) : null}
    </div>
  );
}
