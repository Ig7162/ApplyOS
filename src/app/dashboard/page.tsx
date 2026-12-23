import { Suspense } from "react";
import { PageSkeleton } from "@/components/page-skeleton";
import Link from "next/link";
import { ReviewNavLink } from "@/components/review/review-nav-link";
import { verifySession } from "@/lib/session";
import { SignOutButton } from "@/components/auth/sign-out-button";

async function DashboardContent() {
  const session = await verifySession();
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Welcome, {session.name}</h1>
        <SignOutButton className="tap text-sm underline" />
      </header>
      <nav className="flex flex-wrap gap-x-4 text-sm">
        <Link href="/jobs" className="tap underline">Jobs</Link>
        <Link href="/applications" className="tap underline">Applications</Link>
        <ReviewNavLink />
        <Link href="/outreach" className="tap underline">Outreach</Link>
        <Link href="/network" className="tap underline">Network</Link>
        <Link href="/profile" className="tap underline">Profile &amp; resume</Link>
        <Link href="/system" className="tap underline">System</Link>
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
