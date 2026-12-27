import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/auth-form";
import { getSession } from "@/lib/session";
import { signUpAction } from "../actions-auth";

async function SignupContent() {
  if (await getSession()) redirect("/dashboard");
  return (
    <main className="flex flex-1 items-center justify-center p-4 sm:p-8">
      <AuthForm mode="signup" action={signUpAction} />
    </main>
  );
}

export default function SignupPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <SignupContent />
    </Suspense>
  );
}
