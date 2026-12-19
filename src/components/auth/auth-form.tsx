"use client";

import Link from "next/link";
import { useActionState } from "react";
import type { AuthFormState } from "@/app/actions-auth";

type Action = (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;

const input =
  "w-full rounded-md border border-zinc-300 bg-white px-3 py-2 text-sm text-black outline-none focus:border-zinc-900 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50";

export function AuthForm({ mode, action, next }: { mode: "login" | "signup"; action: Action; next?: string }) {
  const [state, formAction, pending] = useActionState(action, {});
  const isSignup = mode === "signup";
  return (
    <form action={formAction} className="flex w-full max-w-sm flex-col gap-4">
      <h1 className="text-2xl font-semibold">{isSignup ? "Create your account" : "Sign in"}</h1>
      {next ? <input type="hidden" name="next" value={next} /> : null}
      {isSignup ? (
        <label className="flex flex-col gap-1 text-sm">
          Name
          <input name="name" autoComplete="name" required className={input} />
          {state.fieldErrors?.name ? <span role="alert" className="text-red-600">{state.fieldErrors.name[0]}</span> : null}
        </label>
      ) : null}
      <label className="flex flex-col gap-1 text-sm">
        Email
        <input name="email" type="email" autoComplete="email" required className={input} />
        {state.fieldErrors?.email ? <span role="alert" className="text-red-600">Enter a valid email</span> : null}
      </label>
      <label className="flex flex-col gap-1 text-sm">
        Password
        <input
          name="password"
          type="password"
          autoComplete={isSignup ? "new-password" : "current-password"}
          required
          minLength={isSignup ? 12 : undefined}
          className={input}
        />
        {state.fieldErrors?.password ? <span role="alert" className="text-red-600">{state.fieldErrors.password[0]}</span> : null}
      </label>
      {state.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : null}
      <button
        type="submit"
        disabled={pending}
        className="rounded-md bg-zinc-900 px-3 py-2 text-sm font-medium text-white disabled:opacity-60 dark:bg-zinc-50 dark:text-black"
      >
        {pending ? "Please wait…" : isSignup ? "Sign up" : "Sign in"}
      </button>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        {isSignup ? (
          <>Already have an account? <Link href="/login" className="underline">Sign in</Link></>
        ) : (
          <>New here? <Link href="/signup" className="underline">Create an account</Link></>
        )}
      </p>
    </form>
  );
}
