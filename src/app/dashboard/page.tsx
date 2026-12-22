import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { ReviewNavLink } from "@/components/review/review-nav-link";
import { verifySession } from "@/lib/session";
import { signOutAction } from "../actions-auth";

async function DashboardContent() {
  const session = await verifySession();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Welcome, {session.name}</h1>
        <form action={signOutAction}>
          <button type="submit" className="text-sm underline">Sign out</button>
        </form>
      </header>
      <nav className="flex gap-4 text-sm">
        <Link href="/jobs" className="underline">Jobs</Link>
        <Link href="/applications" className="underline">Applications</Link>
        <ReviewNavLink />
        <Link href="/outreach" className="underline">Outreach</Link>
        <Link href="/profile" className="underline">Profile &amp; resume</Link>
        <Link href="/system" className="underline">System</Link>
      </nav>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">Queue job postings under Applications; the live view opens when a run needs you.</p>
    </main>
  );
}

export default function DashboardPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <DashboardContent />
    </Suspense>
  );
}
