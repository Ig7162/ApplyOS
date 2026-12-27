import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { verifySession } from "@/lib/session";

/** The review page replaced the dashboard. The route stays: sign-in and old bookmarks still point here. */
async function DashboardRedirect(): Promise<never> {
  // verifySession redirects signed-out visitors to /login.
  await verifySession();
  redirect("/review");
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DashboardRedirect />
    </Suspense>
  );
}
