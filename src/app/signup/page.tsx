import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth/auth-form";
import { getSession } from "@/lib/session";
import { signUpAction } from "../actions-auth";

export default async function SignupPage() {
  if (await getSession()) redirect("/dashboard");
  return (
    <main className="flex flex-1 items-center justify-center p-8">
      <AuthForm mode="signup" action={signUpAction} />
    </main>
  );
}
