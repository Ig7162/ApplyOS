import Link from "next/link";
import { Suspense } from "react";
import { FeedSettingsForm, AddWatchForm, AutoWatchForm, BrokenBoardActions, FindStartupsForm } from "@/components/jobs/watch-forms";
import { buttonClass } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cardClass } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { FeatureCard } from "@/components/ui/feature-card";
import { MoreList } from "@/components/ui/more-list";
import { menuItemClass } from "@/components/ui/menu-item";
import { RowMenu } from "@/components/ui/row-menu";
import { PageHeader } from "@/components/ui/page-header";
import { pageClass } from "@/components/ui/page";
import { getAutoWatchStartups } from "@/db/startups";
import { env } from "@/lib/env";
import { isOpsAdmin } from "@/lib/ops-access";
import { PageSkeleton } from "@/components/page-skeleton";
import { db } from "@/db";
import { getFeedSettings } from "@/db/feed";
import { watchNames } from "@/db/watch-names";
import { ensureWatchlistSeeded, listWatchCompanies } from "@/db/watchlist";
import { relativeTime } from "@/domain/freshness";
import { verifySession } from "@/lib/session";
import { watchRowAction } from "./actions";

function RowButton({ id, intent, label, menu = false }: { id: string; intent: "enable" | "disable" | "remove" | "accept"; label: string; menu?: boolean }) {
  return (
    <form action={watchRowAction}>
      <input type="hidden" name="id" value={id} />
      <button type="submit" name="intent" value={intent} className={menu ? menuItemClass : buttonClass(intent === "accept" ? "secondary" : "ghost")}>{label}</button>
    </form>
  );
}

/** "greenhouse" -> "Greenhouse". */
const siteName = (ats: string) => ats.charAt(0) + ats.slice(1).toLowerCase();

const isBroken = (r: { lastStatus: string | null }) => r.lastStatus !== null && r.lastStatus !== "OK";

async function WatchlistContent() {
  const session = await verifySession();
  const { userId } = session;
  const now = new Date();
  await ensureWatchlistSeeded(db, userId, now);
  const [rows, settings, autoWatch, admin] = await Promise.all([
    listWatchCompanies(db, userId), getFeedSettings(db, userId), getAutoWatchStartups(db, userId), isOpsAdmin(db, session),
  ]);
  const names = await watchNames(db, rows);
  const shown = rows.map((r) => ({ ...r, name: names.get(r.id) ?? r.name })).sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  const watched = shown.filter((r) => !r.suggested);
  const suggested = shown.filter((r) => r.suggested);

  return (
    <main className={pageClass}>
      <PageHeader
        title="Watchlist &amp; alerts"
        subtitle="Companies you watch are checked every few minutes, and strong new roles raise an alert."
        actions={<Link href="/jobs" className={buttonClass("secondary")}>Back to Jobs</Link>}
      />

      <section className={`${cardClass} flex flex-col gap-3`}>
        <h2 className="font-sans text-sm font-semibold">Add a company</h2>
        <AddWatchForm />
      </section>

      {suggested.length > 0 ? (
        <section className="flex flex-col gap-2">
          <h2 className="font-sans text-sm font-semibold">Suggested <span className="font-mono text-muted">{suggested.length}</span></h2>
          <div className="rounded-xl border border-line bg-card px-4">
            <MoreList
              limit={4}
              className="divide-y divide-line"
              items={suggested.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 py-1.5 text-sm">
                  <span className="mr-auto">{r.name} <span className="text-muted">{siteName(r.ats)}</span></span>
                  <RowButton id={r.id} intent="accept" label="Watch" />
                  <RowButton id={r.id} intent="remove" label="No thanks" />
                </li>
              ))}
            />
          </div>
        </section>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="font-sans text-sm font-semibold">Watching <span className="font-mono text-muted">{watched.filter((r) => r.enabled).length} of {watched.length}</span></h2>
        {watched.length === 0 ? (
          <EmptyState title="You aren't watching any company yet.">Paste a job or board link above.</EmptyState>
        ) : (
          <div className="rounded-xl border border-line bg-card px-4">
            <MoreList
              limit={10}
              className="divide-y divide-line"
              items={[...watched].sort((a, b) => Number(isBroken(b)) - Number(isBroken(a))).map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-3 py-1 text-sm">
                  <span className="mr-auto min-w-0 flex-1">
                    <span className={r.enabled ? "font-medium" : "text-muted"}>{r.name}</span>
                    <span className="block text-[0.8125rem] text-muted">
                      {siteName(r.ats)}
                      {r.lastCheckedAt ? ` · checked ${relativeTime(r.lastCheckedAt, now)}` : " · not checked yet"}
                    </span>
                  </span>
                  {isBroken(r) ? <Badge variant="needs-you">{r.lastStatus === "NOT_FOUND" ? "Board not found" : "Couldn't be read"}</Badge> : null}
                  {r.enabled ? null : <Badge variant="prepared">Paused</Badge>}
                  <RowMenu label={`More for ${r.name}`}>
                    <RowButton id={r.id} intent={r.enabled ? "disable" : "enable"} label={r.enabled ? "Pause" : "Resume"} menu />
                    {r.lastStatus === "NOT_FOUND" ? null : <RowButton id={r.id} intent="remove" label="Remove" menu />}
                  </RowMenu>
                  <BrokenBoardActions id={r.id} name={r.name} broken={r.lastStatus === "NOT_FOUND"} />
                </li>
              ))}
            />
          </div>
        )}
      </section>

      <FeatureCard
        collapsible
        title="Alerts and startups"
        status={[
          settings.emailAlerts ? "Email alerts on" : "Email alerts off",
          settings.autoQueue ? "auto-queue on" : "auto-queue off",
          autoWatch ? "startups watched automatically" : "startups only suggested",
        ].join(" · ")}
      >
        <FeedSettingsForm {...settings} />
        <AutoWatchForm on={autoWatch} />
        {admin ? (
          env.STARTUP_DISCOVERY_ENABLED ? <FindStartupsForm /> : <p className="text-sm text-muted">Startup search is off on this server.</p>
        ) : null}
      </FeatureCard>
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
