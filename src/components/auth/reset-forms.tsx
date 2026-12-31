"use client";

import Link from "next/link";
import { useActionState } from "react";
import { requestResetAction, resetPasswordAction, type AuthFormState, type ForgotState } from "@/app/actions-auth";
import { buttonClass } from "@/components/ui/button";
import { AuthCard, Field } from "./auth-form";

const linkClass = "inline-flex min-h-11 items-center self-center text-sm font-medium text-link underline";

export function ForgotPasswordForm({ ready, minutes }: { ready: boolean; minutes: number }) {
  const [state, action, pending] = useActionState<ForgotState, FormData>(requestResetAction, {});
  return (
    <AuthCard title="Forgot your password?" line={ready ? "We'll email you a link to choose a new one." : undefined}>
      {!ready ? (
        <p className="text-sm">Password reset isn&apos;t set up here. Ask the person who runs this server.</p>
      ) : state.sent ? (
        <p role="status" className="text-sm">
          If that email has an account, a link is on its way. It works for {minutes} minutes. Look in Spam too, and if nothing comes, ask the person who runs this server.
        </p>
      ) : (
        <form action={action} className="flex flex-col gap-4">
          <Field label="Email" name="email" type="email" autoComplete="email" error={state.error} />
          <button type="submit" disabled={pending} className={buttonClass("primary", "w-full")}>{pending ? "Please wait…" : "Email me a link"}</button>
        </form>
      )}
      <Link href="/login" className={linkClass}>Back to sign in</Link>
    </AuthCard>
  );
}

/** The link's token is after the "#" of the address: only this page reads it, when the form is sent. */
function saveNewPassword(prev: AuthFormState, data: FormData): Promise<AuthFormState> {
  data.set("token", window.location.hash.slice(1));
  return resetPasswordAction(prev, data);
}

export function ResetPasswordForm() {
  const [state, action, pending] = useActionState<AuthFormState, FormData>(saveNewPassword, {});
  return (
    <AuthCard title="Choose a new password" line="You'll be signed out everywhere else.">
      <form action={action} className="flex flex-col gap-4">
        <Field label="New password" name="password" type="password" autoComplete="new-password" minLength={12} error={state.fieldErrors?.password?.[0]} />
        {state.error ? <p role="alert" className="rounded-lg bg-danger px-3 py-2 text-sm text-danger-ink">{state.error}</p> : null}
        <button type="submit" disabled={pending} className={buttonClass("primary", "w-full")}>{pending ? "Please wait…" : "Save password"}</button>
      </form>
      <Link href="/forgot-password" className={linkClass}>Ask for a new link</Link>
    </AuthCard>
  );
}
