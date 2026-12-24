/** The appearance choice. It lives in a cookie (not the database) and is applied before first paint. Pure. */
export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

export const THEME_COOKIE = "theme";

/** Reads the choice out of a `document.cookie` / `Cookie` header string. Anything unknown means "system". */
export function parseThemeCookie(cookies: string | null | undefined): Theme {
  const value = cookies?.match(/(?:^|;\s*)theme=([^;]*)/)?.[1]?.trim();
  return value === "light" || value === "dark" ? value : "system";
}

/** The cookie to write for a choice. "system" removes it. */
export function themeCookie(theme: Theme, secure = false): string {
  const age = theme === "system" ? 0 : 31_536_000;
  return `${THEME_COOKIE}=${theme === "system" ? "" : theme}; Path=/; Max-Age=${age}; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/**
 * Runs in <head> before the first paint (node_modules/next/dist/docs/app/guides/preventing-flash-before-hydration.md).
 * Reading the cookie with `cookies()` in the root layout would block every page under Cache Components.
 */
export const THEME_SCRIPT = `try{var m=document.cookie.match(/(?:^|;\\s*)theme=(light|dark)(?:;|$)/);if(m)document.documentElement.setAttribute("data-theme",m[1])}catch(e){}`;
