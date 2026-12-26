/**
 * An in-page notification for desktop browsers. iOS Home Screen apps grant the permission but throw on
 * `new Notification` (only the service worker may show one, which Web Push already does), so failures are ignored.
 */
export function showBrowserNotification(title: string, options: NotificationOptions): void {
  try {
    new Notification(title, options);
  } catch {
    // Not supported here.
  }
}
