"use client";

import Image from "next/image";
import Link from "next/link";
import { useActionState, useId, type ReactNode } from "react";
import type { AuthFormState } from "@/app/actions-auth";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";

type Action = (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;

interface FieldProps {
  label: string;
  name: string;
  type?: string;
  autoComplete: string;
  minLength?: number;
  error?: string;
}

export function Field({ label, error, ...input }: FieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className="flex flex-col gap-1.5 text-sm">
      <label htmlFor={id} className="font-medium">{label}</label>
      <input id={id} required className={fieldClass} aria-invalid={error ? true : undefined} aria-describedby={error ? errorId : undefined} {...input} />
      {error ? <span id={errorId} role="alert" className="text-danger-ink">{error}</span> : null}
    </div>
  );
}

/** The card every signed-out page is made of. */
export function AuthCard({ title, line, children }: { title: string; line?: string; children: ReactNode }) {
  return (
    <div className={`${cardClass} flex w-full max-w-sm flex-col gap-6 sm:p-8`}>
      <div className="flex flex-col items-center gap-3 text-center">
        <Image src="/icons/mark.svg" alt="ApplyOS" width={56} height={56} unoptimized className="rounded-2xl" />
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {line ? <p className="text-sm text-muted">{line}</p> : null}
      </div>
      {children}
    </div>
  );
}

export function AuthForm({ mode, action, next, notice }: {
  mode: "login" | "signup";
  action: Action;
  next?: string;
  /** One line above the form, e.g. after an account was deleted. */
  notice?: string;
}) {
  const [state, formAction, pending] = useActionState(action, {});
  const isSignup = mode === "signup";
  return (
    <AuthCard title={isSignup ? "Create your account" : "Sign in"} line="Your job applications, on autopilot — you stay in control.">
      {notice ? <p role="status" className="rounded-lg bg-inset px-3 py-2 text-center text-sm">{notice}</p> : null}
      <form action={formAction} className="flex flex-col gap-4">
        {next ? <input type="hidden" name="next" value={next} /> : null}
        {isSignup ? <Field label="Name" name="name" autoComplete="name" error={state.fieldErrors?.name?.[0]} /> : null}
        <Field label="Email" name="email" type="email" autoComplete="email" error={state.fieldErrors?.email ? "Enter a valid email" : undefined} />
        <Field
          label="Password"
          name="password"
          type="password"
          autoComplete={isSignup ? "new-password" : "current-password"}
          minLength={isSignup ? 12 : undefined}
          error={state.fieldErrors?.password?.[0]}
        />
        {isSignup ? null : (
          <Link href="/forgot-password" className="inline-flex min-h-11 items-center self-start text-sm text-link underline">Forgot password?</Link>
        )}
        {state.error ? <p role="alert" className="rounded-[10px] bg-danger px-3 py-2 text-sm text-danger-ink">{state.error}</p> : null}
        {isSignup ? (
          <p className="text-sm text-muted">
            The person who runs this server can read what you save here, and AI services help write your answers. You can delete your account at any time.
          </p>
        ) : null}
        <button type="submit" disabled={pending} className={buttonClass("primary", "w-full")}>
          {pending ? "Please wait…" : isSignup ? "Sign up" : "Sign in"}
        </button>
      </form>
      <p className="flex flex-wrap items-center justify-center gap-x-1.5 text-sm text-muted">
        {isSignup ? "Already have an account?" : "New here?"}
        <Link href={isSignup ? "/login" : "/signup"} className="inline-flex min-h-11 items-center font-medium text-link underline">
          {isSignup ? "Sign in" : "Create an account"}
        </Link>
      </p>
    </AuthCard>
  );
}
