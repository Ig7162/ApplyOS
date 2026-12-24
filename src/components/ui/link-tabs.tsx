"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { KeyboardEvent, ReactNode } from "react";
import type { Route } from "next";
import { tabForKey } from "./tab-state";

export interface LinkTab {
  id: string;
  label: string;
  href: string;
  count?: string | number;
}

/**
 * Tabs that are links: the selection is a URL parameter and the server renders the panel. Arrow keys, Home and End move
 * between them like any tablist.
 */
export function LinkTabs({ label, tabs, active, children }: { label: string; tabs: readonly LinkTab[]; active: string; children: ReactNode }) {
  const router = useRouter();

  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const next = tabForKey(e.key, active, tabs);
    const tab = tabs.find((t) => t.id === next);
    if (!tab) return;
    e.preventDefault();
    e.currentTarget.querySelector<HTMLAnchorElement>(`#tab-${tab.id}`)?.focus();
    router.push(tab.href as Route, { scroll: false });
  }

  return (
    <div className="flex flex-col gap-4">
      <div role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex flex-wrap gap-2">
        {tabs.map((t) => {
          const on = t.id === active;
          return (
            <Link
              key={t.id}
              id={`tab-${t.id}`}
              href={t.href as Route}
              scroll={false}
              role="tab"
              aria-selected={on}
              aria-controls="link-tab-panel"
              tabIndex={on ? 0 : -1}
              className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-4 text-sm font-medium ${on ? "border-primary bg-primary text-on-primary" : "border-line-strong bg-card text-secondary-ink hover:bg-soft"}`}
            >
              {t.label}
              {t.count === undefined ? null : (
                <span className={`rounded-full px-2 py-0.5 text-xs ${on ? "bg-card text-ink" : "bg-track text-teal-badge-ink dark:text-ink"}`}>{t.count}</span>
              )}
            </Link>
          );
        })}
      </div>
      <div role="tabpanel" id="link-tab-panel" aria-labelledby={`tab-${active}`} className="flex flex-col gap-3">
        {children}
      </div>
    </div>
  );
}
