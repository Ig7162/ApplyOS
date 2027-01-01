"use client";

import { useState } from "react";
import { chooseSiteAccountAction, ownSiteSignInAction } from "@/app/applications/account-actions";
import { RevealPassword } from "@/components/workday/reveal-password";
import { Button } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import type { SiteAccountPrompt } from "@/db/site-accounts";

/** The account card of a job site other than Workday. Shown only where ApplyOS can do what its button says. */
export function SiteAccountCard({ applicationId, prompt, canCreate, demo, flat, hidePassword }: {
  applicationId: string;
  prompt: SiteAccountPrompt;
  canCreate: boolean;
  demo?: boolean;
  flat?: boolean;
  hidePassword?: boolean;
}) {
  const [own, setOwn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { account, company, host, system, finish, prepared } = prompt;

  async function run(work: () => Promise<{ ok: boolean; error?: string }>, done: () => void) {
    setBusy(true);
    setError(null);
    try {
      const res = await work();
      if (res.ok) done();
      else setError(res.error ?? "That didn't work.");
    } catch {
      setError("Couldn't reach ApplyOS. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function choose() {
    const question = account
      ? `Sign in to ${host} with the saved account?`
      : `Create an account and sign in on ${host}? ApplyOS will use your name and email. Nothing is submitted.`;
    if (!window.confirm(question)) return;
    void run(() => chooseSiteAccountAction(applicationId, account ? "USE_SAVED_ACCOUNT" : "CREATE_ACCOUNT"), () => setSent(true));
  }

  const title = account ? `Sign in to ${company}` : `${company} needs an account`;
  return (
    <section aria-label={title} className={`${flat ? "border-t border-line pt-3" : cardClass} flex w-full flex-col gap-3`}>
      <h2 className={flat ? "text-sm font-medium" : "text-base font-semibold"}>{title}</h2>
      <p className="break-words text-xs text-muted">{host}{account ? ` · ${account.email}` : ""}</p>
      {finish ? <p className="rounded-lg bg-warn p-3 text-sm font-medium text-warn-ink">{finish}</p> : null}
      {!account && system === "oracle" ? <p className="text-sm">This site asks for your email and may send you a code. It uses no password.</p> : null}
      {account && !demo && !hidePassword ? <RevealPassword accountId={account.id} label="Show password" firstTime={!account.passwordSeen} /> : null}
      {!canCreate ? <p className="text-sm text-muted">Saving accounts isn’t set up on this server yet. Until then, sign in yourself.</p> : null}
      {demo ? <p className="text-sm text-muted">Demo mode is on: this is read only.</p> : null}
      {sent ? (
        <p role="status" className="text-sm text-link">{prepared ? "Reopening the application…" : finish ? "Checking…" : "Signing in…"}</p>
      ) : demo ? null : (
        <div className="flex flex-wrap gap-2">
          {canCreate && !finish ? (
            <Button variant="primary" disabled={busy} onClick={choose}>{account ? "Sign in with the saved account" : "Create and sign in"}</Button>
          ) : null}
          {finish ? null : (
            <Button disabled={busy} onClick={() => (prepared ? void run(() => ownSiteSignInAction(applicationId), () => {}) : setOwn(true))}>
              I&apos;ll sign in myself
            </Button>
          )}
        </div>
      )}
      {own ? <p role="status" className="text-sm">Open the live view, take control, sign in, then press I&apos;m done, resume.</p> : null}
      {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
    </section>
  );
}
