"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { showBrowserNotification } from "@/components/notifications/browser-notification";

export interface NotifyItem {
  /** Changes each time an application starts waiting again. */
  key: string;
  title: string;
}

type Permission = NotificationPermission | "unsupported";
const read = (): Permission => ("Notification" in window ? Notification.permission : "unsupported");
const never = () => () => undefined;

/** Browser notifications for items that start waiting while this page is open. No server push. */
export function ReviewNotifier({ items }: { items: readonly NotifyItem[] }) {
  const current = useSyncExternalStore<Permission>(never, read, () => "unsupported");
  const [asked, setAsked] = useState<NotificationPermission | null>(null);
  const permission = asked ?? current;
  const seen = useRef<Set<string> | null>(null);

  useEffect(() => {
    // What is already waiting on first load is on screen: only later arrivals notify.
    const fresh = seen.current ? items.filter((i) => !seen.current?.has(i.key)) : [];
    seen.current = new Set([...(seen.current ?? []), ...items.map((i) => i.key)]);
    if (permission !== "granted") return;
    for (const item of fresh) showBrowserNotification("ApplyOS needs you", { body: item.title, tag: item.key });
  }, [items, permission]);

  if (permission === "default") {
    return (
      <button type="button" className="tap self-start text-xs text-muted underline" onClick={() => void Notification.requestPermission().then(setAsked)}>
        Notify me when something needs review
      </button>
    );
  }
  if (permission === "denied") return <p className="text-xs text-muted">Notifications are blocked for this site in your browser.</p>;
  return null;
}
