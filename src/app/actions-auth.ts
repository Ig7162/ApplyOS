"use server";

import { redirect } from "next/navigation";
import { headers } from "next/headers";
import { APIError } from "better-auth/api";
import { z } from "zod";
import { getAuth } from "@/lib/auth";
import { loadResetMail } from "@/lib/reset-mail";
import { safeNextPath } from "@/lib/safe-redirect";
import { TERMS_REQUIRED, TERMS_VERSION } from "@/domain/terms";

export interface AuthFormState {
  error?: string;
  fieldErrors?: Record<string, string[] | undefined>;
}

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(12, "Use at least 12 characters").max(128);

const signUpSchema = z.object({
  name: z.string().trim().min(1, "Required").max(100),
  email,
  password,
  // The box's value is the version the page showed, so a page left open across a change asks again.
  acceptedTerms: z.literal(TERMS_VERSION, { error: TERMS_REQUIRED }),
});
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
    acceptedTerms: formData.get("acceptedTerms"),
  });
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    // `acceptedTerms` is read by the account hook in auth-factory.ts, which refuses the account without it.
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

export interface ForgotState {
  sent?: boolean;
  error?: string;
}

/** The answer is the same whether or not the email has an account here, and whether or not a mail went out. */
export async function requestResetAction(_prev: ForgotState, formData: FormData): Promise<ForgotState> {
  const parsed = email.safeParse(formData.get("email"));
  if (!parsed.success) return { error: "Enter a valid email." };
  if (!loadResetMail()) return { error: "Password reset isn't set up here. Ask the person who runs this server." };
  try {
    await getAuth().api.requestPasswordReset({ body: { email: parsed.data }, headers: await headers() });
  } catch (err) {
    if (!(err instanceof APIError)) return { error: "Something went wrong. Please try again." };
  }
  return { sent: true };
}

const resetSchema = z.object({ token: z.string().min(10).max(200), password });

/** The link's token is checked and used up by Better Auth; every session of the account ends. */
export async function resetPasswordAction(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const parsed = resetSchema.safeParse({ token: formData.get("token"), password: formData.get("password") });
  const badLink = "This link has expired or was already used. Ask for a new one.";
  if (!parsed.success) {
    const { fieldErrors } = z.flattenError(parsed.error);
    return fieldErrors.token ? { error: badLink } : { fieldErrors };
  }
  try {
    await getAuth().api.resetPassword({ body: { token: parsed.data.token, newPassword: parsed.data.password }, headers: await headers() });
  } catch (err) {
    return { error: message(err, badLink) };
  }
  redirect("/login?reset=1");
}

export async function signOutAction(): Promise<void> {
  try {
    await getAuth().api.signOut({ headers: await headers() });
  } catch {
    // Already signed out; fall through to the redirect.
  }
  redirect("/login");
}
