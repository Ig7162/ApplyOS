"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { readScreeningAction, runScreeningAction } from "@/app/applications/screening-actions";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";
import { PERSONAS } from "@/domain/screening-panel";
import type { ScreeningView } from "@/lib/screening-panel-service";

const FAILURES: Readonly<Record<string, string>> = {
  TOO_MANY_TODAY: "You have used today's mock screenings. Try again tomorrow.",
  NOT_CONFIGURED: "No AI provider is configured.",
  AI_CAP: "The daily AI limit is used up. Try again tomorrow.",
  INVALID_OUTPUT: "The reply could not be read. Try again.",
};

const VERDICT: Readonly<Record<"ADVANCE" | "MAYBE" | "PASS", { label: string; variant: BadgeVariant }>> = {
  ADVANCE: { label: "Advance", variant: "active" },
  MAYBE: { label: "Maybe", variant: "needs-you" },
  PASS: { label: "Pass", variant: "failed" },
};

/** "AI opinion · 2 advance, 1 maybe". */
function summary(view: ScreeningView): string {
  const verdicts = (["ADVANCE", "MAYBE", "PASS"] as const).flatMap((v) => {
    const n = view.personas.filter((p) => p.verdict === v).length;
    return n > 0 ? [`${n} ${VERDICT[v].label.toLowerCase()}`] : [];
  });
  const state = view.state === "QUEUED" ? "running…" : view.state === "OUTDATED" ? "out of date" : view.state === "FAILED" ? "did not run" : verdicts.length > 0 ? verdicts.join(", ") : "not run yet";
  const knockouts = view.knockouts.length;
  return `AI opinion · ${state}${knockouts > 0 ? ` · ${knockouts} possible ${knockouts === 1 ? "knockout" : "knockouts"}` : ""}`;
}

export function ScreeningPanel({ applicationId, initial }: { applicationId: string; initial: ScreeningView }) {
  const [view, setView] = useState(initial);
  const [seen, setSeen] = useState(initial);
  const [pending, start] = useTransition();
  // A server refresh (new resume, new attempt) replaces what is on screen.
  if (seen !== initial) {
    setSeen(initial);
    setView(initial);
  }
  const queued = view.state === "QUEUED";

  useEffect(() => {
    if (!queued) return;
    const timer = setInterval(async () => {
      const next = await readScreeningAction(applicationId).catch(() => null);
      if (!next) return;
      // The pending marker expires if no worker picked the job up.
      setView(next.state === "NONE" || next.state === "OUTDATED" ? { ...next, state: "FAILED" } : next);
    }, 2500);
    return () => clearInterval(timer);
  }, [queued, applicationId]);

  const run = () =>
    start(async () => {
      const next = await runScreeningAction(applicationId);
      if (next) setView(next);
    });

  return (
    <FeatureCard
      collapsible
      title="Mock screening"
      status={summary(view)}
      className="@container"
      action={
        view.state === "DONE" ? null : (
          <Button variant="primary" onClick={run} disabled={pending || queued}>
            {queued ? "Screening…" : view.state === "OUTDATED" ? "Run again" : "Run mock screening"}
          </Button>
        )
      }
    >
      <p className="text-sm text-muted">
        AI opinion, not how any company actually screens. It reads your {view.tailored ? "approved tailored resume" : "profile resume"}, the form answers
        {view.hasPosting ? " and the job posting" : ""}.{view.hasPosting ? "" : " No job description was captured."}
      </p>
      <p role="status" className="sr-only">{queued ? "Running the mock screening" : view.state === "DONE" ? "Mock screening ready" : ""}</p>
      {view.state === "OUTDATED" ? <p className="text-sm">Your resume or application changed since the last run.</p> : null}
      {view.state === "FAILED" ? (
        <p role="alert" className="text-sm text-danger-ink">{FAILURES[view.code ?? ""] ?? "The screening could not be run. Try again."}</p>
      ) : null}
      {view.knockouts.length > 0 ? (
        <div className="rounded-lg bg-warn p-3 text-sm text-warn-ink">
          <h3 className="font-semibold">Possible knockouts</h3>
          <ul className="list-disc pl-5">{view.knockouts.map((k) => <li key={k}>{k}</li>)}</ul>
        </div>
      ) : null}
      {view.personas.length > 0 ? (
        <div className="grid gap-4 @2xl:grid-cols-3">
          {view.personas.map((p) => (
            <article key={p.persona} className="flex min-w-0 flex-col items-start gap-2 border-t border-line pt-3 text-sm">
              <h3 className="font-semibold">{PERSONAS.find((x) => x.id === p.persona)?.title}</h3>
              <Badge variant={VERDICT[p.verdict].variant}>{VERDICT[p.verdict].label}</Badge>
              {p.reasons.length > 0 ? <ul className="list-disc pl-5">{p.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
              {p.suggestions.length > 0 ? (
                <>
                  <h4 className="font-medium">Suggestions</h4>
                  <ul className="list-disc pl-5">
                    {p.suggestions.map((s) => (
                      <li key={s.text}>
                        {s.text}{" "}
                        {s.apply ? (
                          <Link href={`/applications/${applicationId}/live#tailored-resume`} className="tap underline">
                            Apply it
                          </Link>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </article>
          ))}
        </div>
      ) : null}
    </FeatureCard>
  );
}
