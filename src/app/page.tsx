import { redirect } from "next/navigation";
import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import { verifySession } from "@/lib/session";

async function HomeRedirect(): Promise<never> {
  // verifySession redirects signed-out visitors to /login.
  await verifySession();
  redirect("/review");
}

export default function HomePage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <HomeRedirect />
    </Suspense>
  );
}
