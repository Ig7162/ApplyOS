"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** The class for one entry, link or button. */
export const menuItemClass = "flex min-h-11 w-full items-center rounded-md px-3 text-left text-[0.8125rem] hover:bg-inset";

/** A row's "more actions". A native disclosure, so it works before hydration; closes on Escape or a click elsewhere. */
/** `bar`: the menu sits in a bottom bar on phones, so it opens upward there. */
export function RowMenu({ label, children, bar = false }: { label: string; children: ReactNode; bar?: boolean }) {
  const root = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const box = root.current;
      if (!box?.open) return;
      if (e instanceof KeyboardEvent) {
        if (e.key !== "Escape") return;
        box.open = false;
        box.querySelector("summary")?.focus();
      } else if (!box.contains(e.target as Node)) box.open = false;
    };
    document.addEventListener("click", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("click", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details ref={root} className="relative">
      <summary aria-label={label} className="flex h-11 w-11 cursor-pointer list-none items-center justify-center rounded-lg text-muted hover:bg-inset hover:text-ink [&::-webkit-details-marker]:hidden">
        <span aria-hidden className="text-lg leading-none">⋯</span>
      </summary>
      <div className={`absolute right-0 top-12 z-20 flex w-64 flex-col rounded-xl border border-line-strong bg-card p-1.5 shadow-lg ${bar ? "max-sm:bottom-12 max-sm:top-auto" : ""}`}>{children}</div>
    </details>
  );
}
