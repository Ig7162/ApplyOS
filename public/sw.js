/*
 * ApplyOS service worker: push notifications only. There is deliberately NO fetch handler and nothing is cached:
 * pages and API responses hold personal data.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

/** Only paths inside this app are ever opened. */
function appUrl(path) {
  try {
    const url = new URL(typeof path === "string" ? path : "/review", self.location.origin);
    if (url.origin === self.location.origin) return url.href;
  } catch {
    // Fall through.
  }
  return new URL("/review", self.location.origin).href;
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    // An unreadable payload still shows something: iOS drops the subscription of an app that stays silent.
  }
  const url = appUrl(data.url);
  event.waitUntil(
    self.registration.showNotification(typeof data.title === "string" && data.title ? data.title : "ApplyOS", {
      body: typeof data.body === "string" ? data.body : "",
      icon: "/icons/icon-192.png",
      tag: url,
      data: { url },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = appUrl(event.notification.data && event.notification.data.url);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((w) => w.url === url) || windows[0];
      if (open) {
        try {
          await open.focus();
          if (open.url !== url) await open.navigate(url);
          return;
        } catch {
          // A window this worker does not control cannot be navigated.
        }
      }
      await self.clients.openWindow(url);
    })(),
  );
});
