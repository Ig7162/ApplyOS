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
export function LinkTabs({ label, tabs, active, children, extra }: {
  label: string;
  tabs: readonly LinkTab[];
  active: string;
  children: ReactNode;
  /** Sits at the end of the tab row (filters); not part of the tab list. */
  extra?: ReactNode;
}) {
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
      <div className="flex flex-wrap items-center gap-2">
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
              className={`inline-flex min-h-11 items-center gap-2 rounded-full border px-3.5 text-[0.8125rem] font-medium ${on ? "border-line-strong bg-inset text-ink" : "border-line text-muted hover:text-ink"}`}
            >
              {t.label}
              {t.count === undefined ? null : (
                <span className="font-mono text-xs">{t.count}</span>
              )}
            </Link>
          );
        })}
      </div>
      {extra}
      </div>
      <div role="tabpanel" id="link-tab-panel" aria-labelledby={`tab-${active}`} className="flex flex-col gap-3">
        {children}
      </div>
    </div>
  );
}
