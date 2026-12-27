import type { Browser } from "playwright-core";

const PROMPTED = ["geolocation", "notifications", "camera", "microphone"] as const;

/**
 * Answers Chrome's permission bubbles "no" before a page can raise one: nothing here wants the runner's location,
 * notifications, camera or microphone, and a bubble covers the form. Best effort: a browser that refuses is left as is.
 */
export async function denyPermissionPrompts(browser: Browser): Promise<void> {
  try {
    const session = await browser.newBrowserCDPSession();
    for (const name of PROMPTED) await session.send("Browser.setPermission", { permission: { name }, setting: "denied" }).catch(() => undefined);
    // Not detached: Chrome drops the answers with the session that gave them. It closes with the connection.
  } catch {
    // The run goes on; the user can still dismiss a bubble in the live view.
  }
}
