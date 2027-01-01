"use client";

import { useState } from "react";
import { chooseWorkdayAction, signInMyselfAction } from "@/app/applications/workday-actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import type { WorkdayPrompt } from "@/db/workday-accounts";
import { WORKDAY_MESSAGES, type WorkdayChoice } from "@/domain/workday-account";
import { RevealPassword } from "./reveal-password";

/** "Create a Workday account for <Company>?" Shown where nothing is created without the tap on "Create it for me". */
export function WorkdayCard({ applicationId, prompt, canCreate, demo, flat, hidePassword }: {
  applicationId: string;
  prompt: WorkdayPrompt;
  canCreate: boolean;
  /** Demo mode: the stored password cannot be shown. */
  demo?: boolean;
  /** Inside a list row: a hairline instead of a second card. */
  flat?: boolean;
  /** On a list of many applications: the password is read on the live page or under Profile. */
  hidePassword?: boolean;
}) {
  const [own, setOwn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { account, company, tenantHost, finish, prepared } = prompt;

  async function ownSignIn() {
    if (!prepared) return setOwn(true);
    setBusy(true);
    setError(null);
    try {
      const res = await signInMyselfAction(applicationId);
      if (!res.ok) setError(res.error ?? "That didn't work.");
    } catch {
      setError("Couldn't reach ApplyOS. Try again.");
    } finally {
      setBusy(false);
    }
  }

  async function choose(choice: WorkdayChoice) {
    setBusy(true);
    setError(null);
    try {
      const res = await chooseWorkdayAction(applicationId, choice);
      if (res.ok) setSent(true);
      else setError(res.error ?? "That didn't work.");
    } catch {
      setError("Couldn't reach ApplyOS. Try again.");
    } finally {
      setBusy(false);
    }
  }

  const title = finish
    ? `Finish the Workday account for ${company}`
    : !account
    ? `Create a Workday account for ${company}?`
    : account.status === "PENDING_VERIFICATION"
      ? `Verify your Workday account for ${company}`
      : `Sign in to Workday for ${company}`;

  return (
    <section aria-label={title} className={`${flat ? "border-t border-line pt-3" : cardClass} flex w-full flex-col gap-3`}>
      <h2 className={flat ? "text-sm font-medium" : "text-base font-semibold"}>{title}</h2>
      <p className="text-xs text-muted">{tenantHost}{account ? ` · ${account.email}` : ""}</p>
      {finish ? <p className="rounded-lg bg-warn p-3 text-sm font-medium text-warn-ink">{finish}</p> : null}
      {!finish && account?.status === "PENDING_VERIFICATION" ? <p className="text-sm">{WORKDAY_MESSAGES.verify}</p> : null}
      {account && !demo && !hidePassword ? <RevealPassword accountId={account.id} label="Show password" firstTime={!account.passwordSeen} /> : null}
      {!canCreate ? (
        <p className="text-sm text-muted">Saving accounts isn’t set up on this server yet. Until then, sign in yourself.</p>
      ) : null}
      {sent ? (
        <p role="status" className="text-sm text-link">{prepared ? "Reopening the application…" : finish ? "Checking…" : account ? "Signing in…" : "Creating the account…"}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {canCreate ? (
            <Button variant="primary" disabled={busy} onClick={() => void choose(account ? "USE_SAVED_ACCOUNT" : "CREATE_ACCOUNT")}>
              {finish ? "I created it — continue" : account ? "Sign in with the saved account" : "Create it for me"}
            </Button>
          ) : null}
          {finish ? null : <Button disabled={busy} onClick={() => void ownSignIn()}>I&apos;ll sign in myself</Button>}
        </div>
      )}
      {own ? <p role="status" className="text-sm">Open the live view, take control, sign in, then press I&apos;m done, resume.</p> : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </section>
  );
}
