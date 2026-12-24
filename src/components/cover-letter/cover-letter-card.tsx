"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { reviewCoverLetterAction, sendCoverLetterAction, writeCoverLetterAction, type ReviewState } from "@/app/cover-letter/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import type { CoverView } from "@/lib/cover-letter-view";

const FORM_STATE = {
  SENDING: "Adding it to the form…",
  ON_FORM: "On the form.",
  WAITING: "Approved. It goes in when the run reaches the field.",
  FAILED: "Couldn't add it automatically. Copy it, or upload the file yourself.",
  BUSY: "You were typing on the form, so nothing was changed. Try again in a moment.",
} as const;

export function CoverLetterCard({ applicationId, view }: { applicationId: string; view: CoverView }) {
  const router = useRouter();
  const [local, setLocal] = useState({ version: view.version, text: view.text ?? "", issues: view.issues, status: view.status });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // A newer version from the server (a rewrite) replaces what is in the box.
  if (view.version > local.version) setLocal({ version: view.version, text: view.text ?? "", issues: view.issues, status: view.status });

  const version = useRef(view.version);
  const unsaved = useRef<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    version.current = Math.max(version.current, view.version);
  }, [view.version]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const waiting = view.writing || view.formState === "SENDING";
  useEffect(() => {
    if (!waiting) return;
    const poll = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(poll);
  }, [waiting, router]);

  /** Saves and reviews run one at a time, each against the version the last one returned. */
  const send = (change: { confirm?: { sentence: string; code: string }; action?: "approve" | "reject" }) => {
    clearTimeout(timer.current);
    const next = queue.current.then(async () => {
      const text = unsaved.current;
      unsaved.current = null;
      if (text === null && !change.confirm && !change.action) return;
      const result: ReviewState = await reviewCoverLetterAction({ applicationId, version: version.current, ...(text === null ? {} : { text }), ...change });
      setError(result.error ?? null);
      if (result.version === undefined) return;
      version.current = result.version;
      setLocal((now) => ({ ...now, version: result.version!, issues: result.issues ?? now.issues, status: result.status ?? now.status }));
    });
    queue.current = next.catch(() => setError("Couldn't save. Try again."));
    return queue.current;
  };

  const write = (rewrite: boolean) =>
    startTransition(async () => {
      const result = await writeCoverLetterAction(applicationId, rewrite);
      setError(result.error ?? null);
      router.refresh();
    });

  const errors = local.issues.filter((i) => i.severity === "error").length;
  const hasText = view.text !== null;
  const state = view.writing
    ? "Writing a draft…"
    : !hasText
      ? "Written only when a form asks for one, or when you ask here."
      : local.status === "APPROVED"
        ? view.autoApproved
          ? "Used automatically: you have not read this one."
          : "Approved."
        : local.status === "REJECTED"
          ? "Not used."
          : "Draft. Nothing is used until you approve it.";

  return (
    <section aria-labelledby="cover-title" className={`${cardClass} flex flex-col gap-3`}>
      <div className="flex items-center justify-between gap-3">
        <h2 id="cover-title" className="text-[1.0625rem] font-semibold">Cover letter</h2>
        {hasText ? <Badge variant={errors > 0 ? "failed" : local.status === "APPROVED" ? "submitted" : "needs-you"}>{errors > 0 ? "Needs a fix" : local.status === "APPROVED" ? "Approved" : local.status === "REJECTED" ? "Not used" : "Draft"}</Badge> : null}
      </div>
      <p className="text-sm text-muted">{state}</p>
      {view.failure ? <p role="alert" className="text-sm text-danger-ink">{view.failure}</p> : null}

      {hasText && view.readOnly ? <p className="whitespace-pre-wrap rounded-[10px] border border-line p-3 text-sm">{view.text}</p> : null}
      {hasText && !view.readOnly ? (
        <textarea
          aria-label="Cover letter text"
          className={`${fieldClass} min-h-80 leading-relaxed`}
          value={local.text}
          onChange={(e) => {
            const text = e.target.value;
            setLocal((now) => ({ ...now, text, status: "DRAFT" }));
            unsaved.current = text;
            clearTimeout(timer.current);
            timer.current = setTimeout(() => void send({}), 800);
          }}
          onBlur={() => void send({})}
        />
      ) : null}

      {hasText && local.issues.length > 0 ? (
        <ul className="flex flex-col gap-2">
          {local.issues.map((issue, i) => (
            <li key={i} className="flex flex-col gap-1 text-[0.8125rem]">
              <span className="flex flex-wrap items-center gap-2">
                <Badge variant={issue.severity === "error" ? "failed" : issue.severity === "warning" ? "needs-you" : "prepared"}>
                  {issue.severity === "claim" ? "Your claim" : issue.severity === "error" ? "Unsupported" : "Check"}
                </Badge>
                {issue.message}
              </span>
              {issue.sentence ? <span className="text-muted">“{issue.sentence}”</span> : null}
              {!view.readOnly && issue.sentence && issue.severity !== "claim" && issue.code !== "PLACEHOLDER" ? (
                <button type="button" className="min-h-11 self-start text-link underline" onClick={() => void send({ confirm: { sentence: issue.sentence!, code: issue.code } })}>
                  This is true — keep it
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {view.formState && local.status === "APPROVED" ? <p role="status" className="text-sm">{FORM_STATE[view.formState]}</p> : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}

      {view.readOnly ? null : (
        <div className="flex flex-wrap gap-2">
          {hasText && local.status !== "APPROVED" ? (
            <Button type="button" disabled={errors > 0 || view.writing || local.text.trim() === ""} onClick={() => void send({ action: "approve" })}>
              Approve
            </Button>
          ) : null}
          {hasText && local.status === "APPROVED" && (view.formState === "BUSY" || view.formState === "FAILED") ? (
            <Button type="button" onClick={() => startTransition(async () => void (await sendCoverLetterAction(applicationId)))}>Try adding it again</Button>
          ) : null}
          <button type="button" className="min-h-11 px-2 text-sm font-medium text-link underline" disabled={pending || view.writing} onClick={() => write(hasText)}>
            {hasText ? "Write it again" : "Write a cover letter"}
          </button>
          {hasText && local.status !== "REJECTED" ? (
            <button type="button" className="min-h-11 px-2 text-sm font-medium text-muted underline" onClick={() => void send({ action: "reject" })}>
              Don&apos;t use one
            </button>
          ) : null}
        </div>
      )}
    </section>
  );
}
