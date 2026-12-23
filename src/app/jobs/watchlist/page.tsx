import Link from "next/link";
import { Suspense } from "react";
import { FeedSettingsForm, AddWatchForm } from "@/components/jobs/watch-forms";
import { PageSkeleton } from "@/components/page-skeleton";
import { db } from "@/db";
import { getFeedSettings } from "@/db/feed";
import { ensureWatchlistSeeded, listWatchCompanies } from "@/db/watchlist";
import { relativeTime } from "@/domain/freshness";
import { verifySession } from "@/lib/session";
import { watchRowAction } from "./actions";

const small = "tap text-sm underline";
const card = "flex flex-col gap-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800";

function RowButton({ id, intent, label }: { id: string; intent: "enable" | "disable" | "remove" | "accept"; label: string }) {
  return (
    <form action={watchRowAction}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" name="intent" value={intent} className={small}>{label}</button>
    </form>
  );
}

async function WatchlistContent() {
  const { userId } = await verifySession();
  const now = new Date();
  await ensureWatchlistSeeded(db, userId, now);
  const [rows, settings] = await Promise.all([listWatchCompanies(db, userId), getFeedSettings(db, userId)]);
  const watched = rows.filter((r) => !r.suggested);
  const suggested = rows.filter((r) => r.suggested);

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 p-4 pt-14 sm:p-8">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">Watchlist &amp; alerts</h1>
        <nav className="flex gap-4">
          <Link href="/jobs" className={small}>Jobs</Link>
          <Link href="/dashboard" className={small}>Dashboard</Link>
        </nav>
      </header>

      <section className={card}>
        <h2 className="text-lg font-medium">Alerts</h2>
        <FeedSettingsForm {...settings} />
      </section>

      <section className={card}>
        <h2 className="text-lg font-medium">Add a company</h2>
        <AddWatchForm />
      </section>

      {suggested.length > 0 ? (
        <section className={card}>
          <h2 className="text-lg font-medium">Suggested ({suggested.length})</h2>
          <ul className="flex flex-col gap-2">
            {suggested.map((r) => (
              <li key={r.id} className="flex items-center gap-4 text-sm">
                <span className="mr-auto">{r.name} <span className="text-zinc-500">{r.ats.toLowerCase()}</span></span>
                <RowButton id={r.id} intent="accept" label="Watch" />
                <RowButton id={r.id} intent="remove" label="No thanks" />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={card}>
        <h2 className="text-lg font-medium">Watching ({watched.filter((r) => r.enabled).length} of {watched.length})</h2>
        <ul className="flex flex-col divide-y divide-zinc-200 dark:divide-zinc-800">
          {watched.map((r) => (
            <li key={r.id} className="flex items-center gap-4 py-2 text-sm">
              <span className="mr-auto">
                <span className={r.enabled ? "font-medium" : "text-zinc-500"}>{r.name}</span>{" "}
                <span className="text-xs text-zinc-500">
                  {r.ats.toLowerCase()}
                  {r.lastCheckedAt ? ` · checked ${relativeTime(r.lastCheckedAt, now)}` : " · not checked yet"}
                  {r.lastStatus && r.lastStatus !== "OK" ? ` · ${r.lastStatus === "NOT_FOUND" ? "board not found" : "could not be read"}` : ""}
                </span>
              </span>
              <RowButton id={r.id} intent={r.enabled ? "disable" : "enable"} label={r.enabled ? "Pause" : "Resume"} />
              <RowButton id={r.id} intent="remove" label="Remove" />
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}

export default function WatchlistPage() {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <WatchlistContent />
    </Suspense>
  );
}
