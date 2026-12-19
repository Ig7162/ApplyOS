import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { db } from "@/db";
import { getOwnedLiveSummary } from "@/db/application-queries";
import { LiveViewer } from "@/components/live/live-viewer";
import { verifySession } from "@/lib/session";

export default async function LivePage({ params }: { params: Promise<{ id: string }> }) {
  const { userId } = await verifySession();
  const parsed = z.string().uuid().safeParse((await params).id);
  if (!parsed.success) notFound();
  const app = await getOwnedLiveSummary(db, userId, parsed.data);
  if (!app) notFound();

  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 p-8">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">{app.role} at {app.company}</h1>
        <Link href="/dashboard" className="text-sm underline">Dashboard</Link>
      </header>
      <LiveViewer
        applicationId={app.id}
        initial={{ status: app.status, failureCode: app.failureCode, humanActionReason: app.humanActionReason }}
      />
    </main>
  );
}
