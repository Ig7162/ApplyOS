"use client";

import { useActionState, useState } from "react";
import { connectMailAction, disconnectMailAction, getMailStatusAction, setMailEnabledAction, testMailAction, type MailFormState } from "@/app/profile/mail-actions";
import { Button, buttonClass } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { Explain, FeatureCard } from "@/components/ui/feature-card";
import { fieldClass } from "@/components/ui/field";
import { saveOnChange } from "@/components/ui/settings-form";
import { Switch } from "@/components/ui/switch";
import type { MailStatus } from "@/db/mail-connections";

const STATUS: Readonly<Record<MailStatus, string>> = {
  UNTESTED: "Not tested yet",
  OK: "Working",
  AUTH_FAILED: "Google refused the password",
  ERROR: "Couldn't connect",
};
const POLL_MS = 1500;
const POLLS = 20;

export function VerificationInbox({ connection, ready, demo }: {
  /** Null = not connected. The password is never part of it. */
  connection: { address: string; enabled: boolean; status: MailStatus } | null;
  /** The server has the vault key. */
  ready: boolean;
  demo: boolean;
}) {
  const [state, action, pending] = useActionState<MailFormState, FormData>(connectMailAction, {});
  const [test, setTest] = useState<{ busy: boolean; status?: MailStatus; error?: string }>({ busy: false });

  async function runTest() {
    setTest({ busy: true });
    try {
      const before = (await getMailStatusAction())?.checkedAt ?? null;
      const started = await testMailAction();
      if (!started.ok) return setTest({ busy: false, error: started.error ?? "Couldn't start the test." });
      for (let i = 0; i < POLLS; i++) {
        await new Promise((r) => setTimeout(r, POLL_MS));
        const now = await getMailStatusAction();
        if (now && now.checkedAt !== before) return setTest({ busy: false, status: now.status });
      }
      setTest({ busy: false, error: "No answer yet. Is the worker running?" });
    } catch {
      setTest({ busy: false, error: "Couldn't reach ApplyOS. Try again." });
    }
  }

  const status = test.status ?? connection?.status;
  const summary = !ready && !connection ? "Not available on this server" : !connection ? "Off" : `${connection.enabled ? "On" : "Off"} · ${STATUS[status ?? "UNTESTED"]}`;

  return (
    <FeatureCard collapsible level={3} id="verification-inbox" title="Verification inbox" status={summary}>
      <p className="max-w-[65ch] text-sm">
        When a job site emails you a code or link during a run, ApplyOS reads that email and carries on.
      </p>
      {!connection ? (
        <p className="max-w-[65ch] text-sm text-muted">
          You can skip this. Without it, ApplyOS stops at those emails and asks you for the code. Everything else works the same.
        </p>
      ) : null}
      <Explain label="What is read?">
        <p>An app password technically opens your whole mailbox. ApplyOS only looks at new mail from the site a run is on, while that run waits for it. Nothing is marked read, moved, deleted or saved.</p>
        <p>The app password is saved encrypted. Whoever runs this server could still read it. You can revoke it in your Google account at any time.</p>
        <p>Password resets, sign-in alerts, “are you human” codes, texts and authenticator codes stay yours.</p>
      </Explain>
      {!ready ? <p className="text-sm text-muted">The person who runs this server needs to set it up first.</p> : null}
      {connection ? (
        <>
          <p className="text-sm">{connection.address}</p>
          <form action={setMailEnabledAction}>
            <Switch name="enabled" label="Use it during runs" defaultChecked={connection.enabled} disabled={demo} onChange={saveOnChange()} />
          </form>
          {demo ? null : (
            <div className="flex flex-wrap gap-2">
              <Button disabled={test.busy || !ready} onClick={() => void runTest()}>{test.busy ? "Testing…" : "Test connection"}</Button>
              <form action={disconnectMailAction}>
                <ConfirmButton message="Disconnect? The saved app password is deleted." className={buttonClass("danger")}>Disconnect</ConfirmButton>
              </form>
            </div>
          )}
          {test.status ? <p role="status" className="text-sm">{STATUS[test.status]}</p> : null}
          {test.error ? <p role="alert" className="text-sm text-danger-ink">{test.error}</p> : null}
        </>
      ) : null}
      {demo ? <p className="text-sm text-muted">Read only in demo mode.</p> : null}
      {ready && !demo ? (
        <details open={!connection} className="text-sm">
          <summary className="tap cursor-pointer text-link underline">{connection ? "Change the address or password" : "Connect Gmail"}</summary>
          <ol className="mt-2 list-decimal pl-5 text-muted">
            <li>Turn on 2-Step Verification in your Google account.</li>
            <li>
              Create an app password at{" "}
              <a href="https://myaccount.google.com/apppasswords" target="_blank" rel="noreferrer" className="text-link underline">myaccount.google.com/apppasswords</a>.
            </li>
            <li>Paste the 16 letters here.</li>
          </ol>
          <form action={action} className="mt-3 flex flex-col gap-3">
            <label className="flex flex-col gap-1">
              Gmail address
              <input type="email" name="address" required maxLength={254} autoComplete="off" className={fieldClass} />
            </label>
            <label className="flex flex-col gap-1">
              App password
              <input type="password" name="appPassword" required maxLength={64} autoComplete="off" className={fieldClass} />
            </label>
            <Button type="submit" disabled={pending} className="self-start">Connect</Button>
            {state.error ? <p role="alert" className="text-danger-ink">{state.error}</p> : null}
            {state.ok ? <p role="status" className="text-link">Saved. Press Test connection to check it.</p> : null}
          </form>
        </details>
      ) : null}
    </FeatureCard>
  );
}
