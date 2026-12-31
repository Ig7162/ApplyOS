import type { Metadata } from "next";
import { ResetPasswordForm } from "@/components/auth/reset-forms";

export const metadata: Metadata = { referrer: "no-referrer" };

export default function ResetPasswordPage() {
  return (
    <main className="flex flex-1 items-center justify-center p-4 sm:p-8">
      <ResetPasswordForm />
    </main>
  );
}
