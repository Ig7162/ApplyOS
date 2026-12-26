"use client";

import { useSearchParams } from "next/navigation";
import { createContext, use, useRef, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { parseTab, tabForKey, type TabItem } from "./tab-state";

const ActiveTab = createContext<{ active: string; select: (id: string) => void }>({ active: "", select: () => undefined });
export const useTabs = () => use(ActiveTab);

/**
 * Tabs whose selection lives in `?tab=`. Every section stays mounted and the inactive ones are hidden, so one form can
 * span several tabs and nothing typed is lost on switching. Render under <Suspense> on a request-time page.
 */
export function Tabs({ label, tabs, children }: { label: string; tabs: readonly TabItem[]; children: ReactNode }) {
  const active = parseTab(useSearchParams().get("tab"), tabs);
  const list = useRef<HTMLDivElement>(null);
  const revealing = useRef(false);

  const select = (id: string) => {
    const url = new URL(window.location.href);
    url.searchParams.set("tab", id);
    url.hash = "";
    window.history.replaceState(null, "", url);
  };

  function onKeyDown(e: KeyboardEvent) {
    const next = tabForKey(e.key, active, tabs);
    if (!next) return;
    e.preventDefault();
    select(next);
    list.current?.querySelector<HTMLButtonElement>(`#tab-${next}`)?.focus();
  }

  // The browser cannot point at an invalid field on a hidden tab: show that tab, then report it again.
  function onInvalid(e: FormEvent) {
    const field = e.target as HTMLInputElement;
    const section = field.closest<HTMLElement>("[data-tab]");
    if (!section?.hidden || revealing.current) return;
    revealing.current = true;
    select(section.dataset.tab?.split(" ")[0] ?? "");
    setTimeout(() => {
      field.reportValidity();
      revealing.current = false;
    }, 50);
  }

  return (
    <ActiveTab value={{ active, select }}>
      <div ref={list} role="tablist" aria-label={label} onKeyDown={onKeyDown} className="flex flex-wrap border-b border-line sm:gap-x-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            id={`tab-${t.id}`}
            type="button"
            role="tab"
            aria-selected={t.id === active}
            aria-controls="tab-panel"
            tabIndex={t.id === active ? 0 : -1}
            onClick={() => select(t.id)}
            className={`min-h-11 flex-auto whitespace-nowrap px-1 text-[0.8125rem] font-medium sm:flex-none sm:px-2 ${t.id === active ? "text-ink shadow-[inset_0_-2px_0_var(--accent)]" : "text-muted hover:text-ink"}`}
          >
            {t.label}
            {t.count ? (
              <span className="ml-1.5 font-mono text-xs text-warn-ink">
                {t.count}
                <span className="sr-only"> not set</span>
              </span>
            ) : null}
          </button>
        ))}
      </div>
      <div role="tabpanel" id="tab-panel" aria-labelledby={`tab-${active}`} onInvalidCapture={onInvalid}>
        {children}
      </div>
    </ActiveTab>
  );
}

/** Content shown only while one of `tab`'s ids is selected. */
export function TabSection({ tab, className, children }: { tab: string | readonly string[]; className?: string; children: ReactNode }) {
  const { active } = useTabs();
  const ids = typeof tab === "string" ? [tab] : tab;
  return (
    <div data-tab={ids.join(" ")} hidden={!ids.includes(active)} className={className}>
      {children}
    </div>
  );
}

/** A link-styled button that switches tab. */
export function TabButton({ tab, className, children }: { tab: string; className?: string; children: ReactNode }) {
  const { select } = useTabs();
  return (
    <button type="button" className={className} onClick={() => select(tab)}>
      {children}
    </button>
  );
}
