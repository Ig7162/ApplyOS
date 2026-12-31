"use client";

import { SECURITY_CODE_MESSAGE } from "@/domain/security-code";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { submitNowAction, submitProgressAction } from "@/app/applications/[id]/ready/actions";
import { buttonClass } from "@/components/ui/button";
import type { SendFacts } from "@/domain/send-facts";
import { SendSheet } from "./send-sheet";

const POLL_MS = 2000;
/** The worker waits 30 s for the site to confirm; this allows for the reads around it. */
const GIVE_UP_MS = 90_000;
const big = "min-h-12 whitespace-nowrap";

/** Fixed to the bottom of a phone screen; stays at the foot of the window elsewhere. */
export function ActionBar({ children }: { children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label="Actions"
      className="z-40 flex flex-col gap-2 border-t border-line bg-card p-3 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:sticky sm:bottom-14 sm:rounded-xl sm:border md:bottom-4"
    >
      {children}
    </div>
  );
}

export const NotNow = () => (
  <Link href="/review" className={buttonClass("ghost", big)}>Not now</Link>
);

type Phase = { kind: "idle" } | { kind: "sending"; since: string | null } | { kind: "stopped"; message: string; reasons: string[] };

export function ReadyActions({ applicationId, company, offerSubmit, why = null, locked = false, facts }: {
  applicationId: string;
  company: string;
  offerSubmit: boolean;
  /** Why Submit is not offered here. */
  why?: string | null;
  /** The submit lock is on: the live view cannot send it either. */
  locked?: boolean;
  /** What the sheet before Submit names. */
  facts?: SendFacts | undefined;
}) {
  const [asking, setAsking] = useState(false);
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
        const code = p.reasons?.includes(SECURITY_CODE_MESSAGE) === true;
        const message = code ? SECURITY_CODE_MESSAGE : p.result === "BLOCKED" ? "Not submitted. Still to do:" : "Submit was pressed but not confirmed. Check your email first.";
        setPhase({ kind: "stopped", message, reasons: code ? [] : (p.reasons ?? []) });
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
    setAsking(false);
    setPhase({ kind: "sending", since: null });
    const r = await submitNowAction(applicationId, true).catch(() => ({ ok: false as const, error: "Couldn't reach ApplyOS. Try again." }));
    setPhase(r.ok ? { kind: "sending", since: r.at } : { kind: "stopped", message: r.error, reasons: [] });
  };

  const live = `/applications/${applicationId}/live` as const;
  const submitting = offerSubmit && phase.kind !== "stopped";
  return (
    <ActionBar>
      {phase.kind === "stopped" ? (
        <div role="alert" className="max-h-40 overflow-y-auto text-sm text-danger-ink">
          <p className="font-medium">{phase.message}</p>
          {phase.reasons.length > 0 ? <ul className="list-disc pl-5">{phase.reasons.map((r) => <li key={r}>{r}</li>)}</ul> : null}
        </div>
      ) : why ? (
        <p className="text-sm text-muted">{why}</p>
      ) : null}
      <div className="flex items-center gap-2 sm:justify-end">
        <NotNow />
        {submitting ? (
          <>
            <Link href={live} className={buttonClass("secondary", big)}>Edit answers</Link>
            <button type="button" onClick={() => setAsking(true)} disabled={phase.kind === "sending"} className={buttonClass("primary", `${big} max-sm:flex-1 sm:px-8`)}>
              {phase.kind === "sending" ? "Submitting…" : "Submit"}
            </button>
            <SendSheet open={asking} company={company} facts={facts} onSend={() => void submit()} onClose={() => setAsking(false)} />
          </>
        ) : (
          <Link href={live} className={buttonClass(locked ? "secondary" : "primary", `${big} max-sm:flex-1`)}>{locked ? "Watch live view" : "Open live view"}</Link>
        )}
      </div>
    </ActionBar>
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
