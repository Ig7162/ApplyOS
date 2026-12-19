"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { safeNextPath } from "@/lib/safe-redirect";

export interface AuthFormState {
  error?: string;
  fieldErrors?: Record<string, string[] | undefined>;
}

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(12, "Use at least 12 characters").max(128);

const signUpSchema = z.object({ name: z.string().trim().min(1, "Required").max(100), email, password });
const signInSchema = z.object({ email, password: z.string().min(1).max(128) });

function message(err: unknown, fallback: string): string {
  // Keep messages generic: do not reveal whether an email is registered or log credentials.
  if (err instanceof APIError) return fallback;
  return "Something went wrong. Please try again.";
}

export async function signUpAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = signUpSchema.safeParse({
    name: formData.get("name"),
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    await getAuth().api.signUpEmail({ body: parsed.data, headers: await headers() });
  } catch (err) {
    return { error: message(err, "Could not create an account with those details.") };
  }
  redirect("/dashboard");
}

export async function signInAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = signInSchema.safeParse({ email: formData.get("email"), password: formData.get("password") });
  if (!parsed.success) return { error: "Enter your email and password." };
  try {
    await getAuth().api.signInEmail({ body: parsed.data, headers: await headers() });
  } catch (err) {
    return { error: message(err, "Invalid email or password.") };
  }
  redirect(safeNextPath(formData.get("next")));
}

export async function signOutAction(): Promise<void> {
  try {
    await getAuth().api.signOut({ headers: await headers() });
  } catch {
    // Already signed out; fall through to the redirect.
  }
  redirect("/login");
}
