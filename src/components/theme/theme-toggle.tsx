"use client";

import { useSyncExternalStore } from "react";
import { parseThemeCookie, THEMES, themeCookie, type Theme } from "@/domain/theme";

const CHANGED = "applyos:theme";
const LABEL: Readonly<Record<Theme, string>> = { system: "System", light: "Light", dark: "Dark" };

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange);
  return () => window.removeEventListener(CHANGED, onChange);
}

function choose(theme: Theme) {
  document.cookie = themeCookie(theme, window.location.protocol === "https:");
  if (theme === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", theme);
  window.dispatchEvent(new Event(CHANGED));
}

/** System / Light / Dark. Shown in the shell's More menu and on Profile. */
export function ThemeToggle({ label = "Appearance" }: { label?: string }) {
  const theme = useSyncExternalStore<Theme>(subscribe, () => parseThemeCookie(document.cookie), () => "system");
  return (
    <div role="group" aria-label={label} className="grid grid-cols-3 gap-1 rounded-lg bg-inset p-1">
      {THEMES.map((t) => (
        <button
          key={t}
          type="button"
          aria-pressed={t === theme}
          onClick={() => choose(t)}
          className="min-h-9 rounded-md px-2 text-xs font-medium text-muted hover:text-ink aria-pressed:bg-card aria-pressed:text-ink aria-pressed:shadow-[0_0_0_1px_var(--line-strong)]"
        >
          {LABEL[t]}
        </button>
      ))}
    </div>
  );
}
