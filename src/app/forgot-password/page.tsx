import { connection } from "next/server";
import { Suspense } from "react";
import { ForgotPasswordForm } from "@/components/auth/reset-forms";
import { PageSkeleton } from "@/components/page-skeleton";
import { RESET_LINK_MINUTES } from "@/domain/reset-link";
import { loadResetMail } from "@/lib/reset-mail";

async function ForgotPasswordContent() {
  // Read when asked for, not when built: the settings can change without a new build.
  await connection();
  return (
    <main className="flex flex-1 items-center justify-center p-4 sm:p-8">
      <ForgotPasswordForm ready={loadResetMail() !== null} minutes={RESET_LINK_MINUTES} />
    </main>
  );
}

export default function ForgotPasswordPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <ForgotPasswordContent />
    </Suspense>
  );
}
