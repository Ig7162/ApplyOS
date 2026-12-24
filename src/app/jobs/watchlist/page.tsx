import Link from "next/link";
import { Suspense } from "react";
import { FeedSettingsForm, AddWatchForm, AutoWatchForm, FindStartupsForm } from "@/components/jobs/watch-forms";
import { buttonClass } from "@/components/ui/button";
import { cardClass } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { getAutoWatchStartups } from "@/db/startups";
import { env } from "@/lib/env";
import { isOpsAdmin } from "@/lib/ops-access";
import { PageSkeleton } from "@/components/page-skeleton";
import { db } from "@/db";
import { getFeedSettings } from "@/db/feed";
import { ensureWatchlistSeeded, listWatchCompanies } from "@/db/watchlist";
import { relativeTime } from "@/domain/freshness";
import { verifySession } from "@/lib/session";
import { watchRowAction } from "./actions";

const card = `${cardClass} flex flex-col gap-3`;

function RowButton({ id, intent, label }: { id: string; intent: "enable" | "disable" | "remove" | "accept"; label: string }) {
  return (
    <form action={watchRowAction}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" name="intent" value={intent} className={buttonClass(intent === "accept" ? "secondary" : "ghost")}>{label}</button>
    </form>
  );
}

async function WatchlistContent() {
  const session = await verifySession();
  const { userId } = session;
  const now = new Date();
  await ensureWatchlistSeeded(db, userId, now);
  const [rows, settings, autoWatch, admin] = await Promise.all([
    listWatchCompanies(db, userId), getFeedSettings(db, userId), getAutoWatchStartups(db, userId), isOpsAdmin(db, session),
  ]);
  const watched = rows.filter((r) => !r.suggested);
  const suggested = rows.filter((r) => r.suggested);

  return (
    <main className={pageClass}>
      <PageHeader title="Watchlist &amp; alerts" actions={<Link href="/jobs" className={buttonClass("secondary")}>Back to Jobs</Link>} />

      <section className={card}>
        <h2 className="text-lg font-semibold">Alerts</h2>
        <FeedSettingsForm {...settings} />
      </section>

      <section className={card}>
        <h2 className="text-lg font-semibold">Add a company</h2>
        <AddWatchForm />
      </section>

      <section className={card}>
        <h2 className="text-lg font-semibold">Startups</h2>
        <AutoWatchForm on={autoWatch} />
        {admin ? (
          env.STARTUP_DISCOVERY_ENABLED ? (
            <FindStartupsForm />
          ) : (
            <p className="text-sm text-muted">Startup discovery is off. Set STARTUP_DISCOVERY_ENABLED=true (and keep job sync on) to search for new startups.</p>
          )
        ) : null}
      </section>

      {suggested.length > 0 ? (
        <section className={card}>
          <h2 className="text-lg font-semibold">Suggested ({suggested.length})</h2>
          <ul className="flex flex-col gap-2">
            {suggested.map((r) => (
              <li key={r.id} className="flex items-center gap-4 text-sm">
                <span className="mr-auto">{r.name} <span className="text-muted">{r.ats.toLowerCase()}</span></span>
                <RowButton id={r.id} intent="accept" label="Watch" />
                <RowButton id={r.id} intent="remove" label="No thanks" />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className={card}>
        <h2 className="text-lg font-semibold">Watching ({watched.filter((r) => r.enabled).length} of {watched.length})</h2>
        <ul className="flex flex-col divide-y divide-line">
          {watched.map((r) => (
            <li key={r.id} className="flex items-center gap-4 py-2 text-sm">
              <span className="mr-auto">
                <span className={r.enabled ? "font-medium" : "text-muted"}>{r.name}</span>{" "}
                <span className="text-xs text-muted">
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
