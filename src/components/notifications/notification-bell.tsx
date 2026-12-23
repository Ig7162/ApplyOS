"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { z } from "zod";
import { markNotificationsReadAction } from "@/app/notification-actions";
import { showBrowserNotification } from "./browser-notification";

const POLL_MS = 30_000;

const feed = z.object({
  unread: z.number().int().nonnegative(),
  items: z.array(z.object({ id: z.string(), kind: z.string(), title: z.string(), company: z.string(), url: z.union([z.string().url(), z.literal("/review")]), score: z.number(), readAt: z.string().nullable() })),
});
type Feed = z.infer<typeof feed>;

/** Bell with unread count; also raises browser notifications for alerts that arrive while a tab is open. */
export function NotificationBell() {
  const [data, setData] = useState<Feed | null>(null);
  const [open, setOpen] = useState(false);
  const [permission, setPermission] = useState<NotificationPermission | null>(null);
  const known = useRef<Set<string> | null>(null);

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
            const prepared = item.kind === "prepared";
            showBrowserNotification(prepared ? "ApplyOS needs you" : "New job match", { body: prepared ? item.title : `${item.title} at ${item.company}`, tag: item.id });
          }
        }
      }
      known.current = new Set([...(known.current ?? []), ...next.items.map((i) => i.id)]);
    } catch (err) {
      console.warn("could not load notifications", err);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load]);

  if (!data) return null;
  return (
    <div className="fixed right-[max(0.75rem,env(safe-area-inset-right))] top-[max(0.5rem,env(safe-area-inset-top))] z-50 flex flex-col items-end gap-2 text-sm">
      <button
        type="button"
        aria-label={`Notifications, ${data.unread} unread`}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="tap flex items-center gap-1 rounded-full border border-zinc-300 bg-white px-3 py-1 text-black shadow dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50"
      >
        <span aria-hidden>🔔</span>
        {data.unread > 0 ? <span className="rounded-full bg-red-600 px-1.5 text-xs font-medium text-white">{data.unread}</span> : null}
      </button>
      {open ? (
        <div className="flex max-h-96 w-80 max-w-[calc(100vw-1.5rem)] flex-col gap-2 overflow-y-auto rounded-lg border border-zinc-200 bg-white p-3 text-black shadow-lg dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-50">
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
            <a key={i.id} href={i.url} {...(i.kind === "prepared" ? {} : { target: "_blank", rel: "noopener noreferrer" })} className={i.readAt ? "text-zinc-500" : "font-medium"}>
              {i.kind === "prepared" ? i.title : `${i.title} at ${i.company} (${i.score})`}
            </a>
          ))}
        </div>
      ) : null}
    </div>
  );
}
