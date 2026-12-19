import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/auth-form";
import { getSession } from "@/lib/session";
import { safeNextPath } from "@/lib/safe-redirect";
import { signInAction } from "../actions-auth";

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNextPath((await searchParams).next);
  if (await getSession()) redirect(next);
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <AuthForm mode="login" action={signInAction} next={next} />
    </main>
  );
}
