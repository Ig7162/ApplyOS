import Link from "next/link";
import { verifySession } from "@/lib/session";
import { signOutAction } from "../actions-auth";

export default async function DashboardPage() {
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
        <Link href="/profile" className="underline">Profile &amp; resume</Link>
      </nav>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">The application queue arrives in a later milestone.</p>
    </main>
  );
}
