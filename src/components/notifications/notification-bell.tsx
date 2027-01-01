"use client";

import { usePathname } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { hasShell, PUBLIC_DOCS } from "@/components/shell/nav";
import { z } from "zod";
import { markNotificationsReadAction } from "@/app/notification-actions";
import { showBrowserNotification } from "./browser-notification";

const POLL_MS = 30_000;

const feed = z.object({
  unread: z.number().int().nonnegative(),
  items: z.array(z.object({ id: z.string(), kind: z.string(), title: z.string(), company: z.string(), url: z.union([z.string().url(), z.literal("/review")]), score: z.number(), readAt: z.string().nullable() })),
});
type Feed = z.infer<typeof feed>;

/** Alerts about the user's own queue: a title only, opening /review in the same tab. */
const isTitleOnly = (kind: string) => kind === "prepared" || kind === "overnight";

/** Bell with unread count; also raises browser notifications for alerts that arrive while a tab is open. */
export function NotificationBell() {
  const [data, setData] = useState<Feed | null>(null);
  const [open, setOpen] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const known = useRef<Set<string> | null>(null);
  // Signed-out pages have no bell, so there is nothing to ask for. The public ones may have no one signed in.
  const pathname = usePathname();
  const signedIn = hasShell(pathname) && !PUBLIC_DOCS.includes(pathname);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      // Signed out: no bell.
      if (!res.ok) return setData(null);
      const next = feed.parse(await res.json());
      setData(next);
      if ("Notification" in window) {
        setPermission(Notification.permission);
        if (known.current && Notification.permission === "granted") {
          for (const item of next.items) {
            // The tag stops several open tabs from stacking the same alert.
            if (item.readAt || known.current.has(item.id)) continue;
            const plain = isTitleOnly(item.kind);
            const heading = item.kind === "overnight" ? "Overnight summary" : plain ? "ApplyOS needs you" : "New job match";
            showBrowserNotification(heading, { body: plain ? item.title : `${item.title} at ${item.company}`, tag: item.id });
          }
        }
      }
      known.current = new Set([...(known.current ?? []), ...next.items.map((i) => i.id)]);
    } catch (err) {
      console.warn("could not load notifications", err);
    }
  }, []);

  useEffect(() => {
    if (!signedIn) return;
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load, signedIn]);

  if (!data || !signedIn) return null;
  return (
    <div className="fixed right-[max(0.75rem,env(safe-area-inset-right))] top-[max(0.5rem,env(safe-area-inset-top))] z-50 flex flex-col items-end gap-2 text-sm">
      <button
        type="button"
        aria-label={`Notifications, ${data.unread} unread`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-line bg-card px-3 text-muted hover:text-ink"
      >
        <svg aria-hidden viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9a6 6 0 1112 0c0 6 2 7 2 7H4s2-1 2-7M10 20a2 2 0 004 0" />
        </svg>
        {data.unread > 0 ? <span className="font-mono text-xs font-medium text-link">{data.unread}</span> : null}
      </button>
      {open ? (
        <div className="flex max-h-96 w-80 max-w-[calc(100vw-1.5rem)] flex-col gap-2 overflow-y-auto rounded-xl border border-line-strong bg-card p-3 text-ink shadow-lg">
          {permission === "default" ? (
            <button type="button" className="self-start underline" onClick={() => void Notification.requestPermission().then(setPermission)}>
              Turn on browser notifications
            </button>
          ) : null}
          {data.unread > 0 ? (
            <button type="button" className="self-start underline" onClick={() => void markNotificationsReadAction().then(load)}>
              Mark all read
            </button>
          ) : null}
          {data.items.length === 0 ? <p>No alerts yet.</p> : null}
          {data.items.map((i) => (
            <a key={i.id} href={i.url} {...(isTitleOnly(i.kind) ? {} : { target: "_blank", rel: "noopener noreferrer" })} className={i.readAt ? "text-muted" : "font-medium"}>
              {isTitleOnly(i.kind) ? i.title : `${i.title} at ${i.company} (${i.score})`}
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}
