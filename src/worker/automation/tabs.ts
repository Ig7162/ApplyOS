/**
 * New tabs and popups. The run holds ONE PageLike that always speaks to the current tab, so every holder of it (actors,
 * rechecks, screenshots, the wait for the human) follows a switch. Only the agent loop switches, only to a tab its own
 * allowed click opened, and only when `tabDecision` says so. Tabs left behind stay open and idle until the run ends.
 */
import { accountSite, isAtsUrl, isForbidden, sameOrigin } from "./generic/urls";
import type { PageLike } from "./types";

/** What a tab needs beyond PageLike (Playwright's Page has both). */
export interface TabPage extends PageLike {
  close(): Promise<void>;
  isClosed(): boolean;
}

export interface Tabs {
  /** Always the current tab. */
  readonly page: PageLike;
  /** Tabs opened since the last call. */
  opened(): TabPage[];
  switchTo(tab: TabPage): void;
  /** Opens an address in a tab of its own, looks, and closes it; the current tab is untouched. Absent = one tab only. */
  openAside?<T>(url: string, look: (tab: TabPage, response: unknown) => Promise<T>): Promise<T>;
  /** Closes every tab but the current one. */
  closeOthers(): Promise<void>;
}

export function createTabs(
  first: TabPage,
  onNewPage: (listener: (page: TabPage) => void) => void,
  newPage?: () => Promise<TabPage>,
): Tabs {
  let current = first;
  const known = new Set<TabPage>([first]);
  const fresh: TabPage[] = [];
  onNewPage((page) => {
    if (known.has(page)) return;
    known.add(page);
    fresh.push(page);
  });
  const page: PageLike = {
    url: () => current.url(),
    frames: () => current.frames?.() ?? [],
    goto: (url, options) => current.goto(url, options),
    content: () => current.content(),
    locator: (selector) => current.locator(selector),
    waitForLoadState: (state) => current.waitForLoadState(state),
    screenshot: async (options) => {
      if (!current.screenshot) throw new Error("screenshots are not available");
      return current.screenshot(options);
    },
    evaluate: (fn, arg) => current.evaluate(fn, arg),
  };
  return {
    page,
    opened: () => fresh.splice(0).filter((p) => !p.isClosed()),
    switchTo: (tab) => {
      current = tab;
    },
    ...(newPage
      ? {
          openAside: async <T>(url: string, look: (tab: TabPage, response: unknown) => Promise<T>): Promise<T> => {
            const tab = await newPage();
            // Ours, not a popup of the page's: never offered to the loop.
            known.add(tab);
            const at = fresh.indexOf(tab);
            if (at >= 0) fresh.splice(at, 1);
            try {
              return await look(tab, await tab.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }));
            } finally {
              await tab.close().catch(() => {});
            }
          },
        }
      : {}),
    closeOthers: async () => {
      await Promise.all([...known].filter((p) => p !== current && !p.isClosed()).map((p) => p.close().catch(() => {})));
    },
  };
}

const SIGN_IN_HOSTS = [
  "accounts.google.com", "login.microsoftonline.com", "login.live.com", "appleid.apple.com", "okta.com", "auth0.com",
  "onelogin.com", "facebook.com", "github.com",
];
const SIGN_IN_PATH = /\/(oauth2?|openid|authorize|saml2?|sso)(\/|$)/i;

/**
 * "follow": the application continues there. "sign_in": an identity provider or OAuth window, always the user's.
 * "foreign": another site, the user's, like a link to it. LinkedIn and Indeed are never followed.
 */
export function tabDecision(url: string, from: string, claimed: (url: string) => boolean): "follow" | "sign_in" | "foreign" {
  const u = URL.canParse(url) ? new URL(url) : null;
  if (!u || !u.protocol.startsWith("http")) return "foreign";
  const host = u.hostname.toLowerCase();
  if (SIGN_IN_HOSTS.some((d) => host === d || host.endsWith(`.${d}`)) || SIGN_IN_PATH.test(u.pathname)) return "sign_in";
  if (isForbidden(url)) return "foreign";
  return sameOrigin(url, from) || claimed(url) || accountSite(url) !== null || isAtsUrl(url) ? "follow" : "foreign";
}
