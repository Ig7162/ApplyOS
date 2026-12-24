"use client";

import { useState } from "react";
import { chooseWorkdayAction } from "@/app/applications/workday-actions";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import type { WorkdayPrompt } from "@/db/workday-accounts";
import { WORKDAY_MESSAGES, type WorkdayChoice } from "@/domain/workday-account";
import { RevealPassword } from "./reveal-password";

/** "Create a Workday account for <Company>?" Nothing is created without the tap on "Create it for me". */
export function WorkdayCard({ applicationId, prompt, canCreate, demo }: {
  applicationId: string;
  prompt: WorkdayPrompt;
  canCreate: boolean;
  /** Demo mode: the stored password cannot be shown. */
  demo?: boolean;
}) {
  const [own, setOwn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { account, company, tenantHost } = prompt;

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

  const title = !account
    ? `Create a Workday account for ${company}?`
    : account.status === "PENDING_VERIFICATION"
      ? `Verify your Workday account for ${company}`
      : `Sign in to Workday for ${company}`;

  return (
    <section aria-label={title} className={`${cardClass} flex w-full flex-col gap-3`}>
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-xs text-muted">{tenantHost}{account ? ` · ${account.email}` : ""}</p>
      {account?.status === "PENDING_VERIFICATION" ? <p className="text-sm">{WORKDAY_MESSAGES.verify}</p> : null}
      {account && !demo ? <RevealPassword accountId={account.id} label="Show password" firstTime={!account.passwordSeen} /> : null}
      {!canCreate ? (
        <p className="text-sm text-muted">Set VAULT_ENCRYPTION_KEY on the server to let ApplyOS keep accounts. Until then, sign in yourself.</p>
      ) : null}
      {sent ? (
        <p role="status" className="text-sm text-link">{account ? "Signing in…" : "Creating the account…"}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {canCreate ? (
            <Button variant="primary" disabled={busy} onClick={() => void choose(account ? "USE_SAVED_ACCOUNT" : "CREATE_ACCOUNT")}>
              {account ? "Sign in with the saved account" : "Create it for me"}
            </Button>
          ) : null}
          <Button disabled={busy} onClick={() => setOwn(true)}>I&apos;ll sign in myself</Button>
        </div>
      )}
      {own ? <p role="status" className="text-sm">Open the live view, take control, sign in, then press I&apos;m done, resume.</p> : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </section>
  );
}
