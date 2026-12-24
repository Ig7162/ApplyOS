"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { submitNowAction, submitProgressAction } from "@/app/applications/[id]/ready/actions";
import { buttonClass } from "@/components/ui/button";

const POLL_MS = 2000;
/** The worker waits 30 s for the site to confirm; this allows for the reads around it. */
const GIVE_UP_MS = 90_000;
const big = "w-full min-h-14 text-base";

type Phase = { kind: "idle" } | { kind: "sending"; since: string | null } | { kind: "stopped"; message: string; reasons: string[] };

export function ReadyActions({ applicationId, offerSubmit }: { applicationId: string; offerSubmit: boolean }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const since = phase.kind === "sending" ? phase.since : null;

  useEffect(() => {
    if (!since) return;
    const started = Date.now();
    let done = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const p = await submitProgressAction(applicationId, since).catch(() => null);
      if (done) return;
      if (p?.result) {
        setPhase({ kind: "stopped", message: p.result === "BLOCKED" ? "Not submitted. Still to do:" : "Submit was pressed but not confirmed. Check your email first.", reasons: p.reasons ?? [] });
        router.refresh();
      } else if (p && p.status !== "AWAITING_HUMAN") {
        setPhase({ kind: "idle" });
        router.refresh();
      } else if (Date.now() - started > GIVE_UP_MS) {
        setPhase({ kind: "stopped", message: "No answer yet. Open the live view to see what happened.", reasons: [] });
      } else {
        timer = setTimeout(() => void poll(), POLL_MS);
      }
    };
    timer = setTimeout(() => void poll(), POLL_MS);
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [since, applicationId, router]);

  const submit = async () => {
    setPhase({ kind: "sending", since: null });
    const r = await submitNowAction(applicationId).catch(() => ({ ok: false as const, error: "Couldn't reach ApplyOS. Try again." }));
    setPhase(r.ok ? { kind: "sending", since: r.at } : { kind: "stopped", message: r.error, reasons: [] });
  };

  return (
    <div className="flex flex-col gap-3">
      {phase.kind === "stopped" ? (
        <div role="alert" className="text-sm text-danger-ink">
          <p className="font-medium">{phase.message}</p>
          {phase.reasons.length > 0 ? <ul className="list-disc pl-5">{phase.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
        </div>
      ) : null}
      {offerSubmit && phase.kind !== "stopped" ? (
        <button type="button" onClick={() => void submit()} disabled={phase.kind === "sending"} className={buttonClass("primary", big)}>
          {phase.kind === "sending" ? "Checking and submitting…" : "Submit"}
        </button>
      ) : null}
      <Link href={`/applications/${applicationId}/live`} className={buttonClass("secondary", big)}>Open live view</Link>
      <Link href="/review" className={buttonClass("ghost", big)}>Not now</Link>
    </div>
  );
}

/** Keeps the page current while the run is still filling. */
export function RefreshWhileFilling() {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => router.refresh(), 5000);
    return () => clearInterval(timer);
  }, [router]);
  return null;
}
