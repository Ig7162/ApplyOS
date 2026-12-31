import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/auth-form";
import { getSession } from "@/lib/session";
import { safeNextPath } from "@/lib/safe-redirect";
import { signInAction } from "../actions-auth";

type Params = Promise<{ next?: string; deleted?: string; reset?: string }>;

async function LoginContent({ searchParams }: { searchParams: Params }) {
  const params = await searchParams;
  const next = safeNextPath(params.next);
  if (await getSession()) redirect(next);
  return (
    <main className="flex flex-1 items-center justify-center p-4 sm:p-8">
      <AuthForm mode="login" action={signInAction} next={next} notice={params.deleted === "1" ? "Your account and everything in it is deleted." : params.reset === "1" ? "Your new password is saved. Sign in with it." : undefined} />
    </main>
  );
}

export default function LoginPage({ searchParams }: { searchParams: Params }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <LoginContent searchParams={searchParams} />
    </Suspense>
  );
}
