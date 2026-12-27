"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { sendTestPushAction, setPushEnabledAction, subscribePushAction, unsubscribePushAction, type PushActionResult } from "@/app/profile/push-actions";
import { SERVICE_WORKER_URL } from "@/components/pwa/register-sw";
import { buttonClass } from "@/components/ui/button";
import { FeatureCard } from "@/components/ui/feature-card";

const btn = buttonClass("secondary");

/** What this browser can do, read on the client only. */
type Support = "loading" | "insecure" | "install_first" | "unsupported" | "ready";

function detect(): Support {
  if (!window.isSecureContext) return "insecure";
  const nav = navigator as Navigator & { standalone?: boolean };
  // iPadOS reports itself as a Mac, but no Mac has a touch screen.
  const ios = /iPhone|iPad|iPod/.test(nav.userAgent) || (/Macintosh/.test(nav.userAgent) && nav.maxTouchPoints > 1);
  const installed = nav.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  if (ios && !installed) return "install_first";
  return "serviceWorker" in nav && "PushManager" in window && "Notification" in window ? "ready" : "unsupported";
}
const never = () => () => undefined;

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const raw = window.atob(base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "="));
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) out[i] = raw.charCodeAt(i);
  return out;
}

const sameBytes = (a: ArrayBuffer | null, b: Uint8Array) => a !== null && a.byteLength === b.length && new Uint8Array(a).every((v, i) => v === b[i]);

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: "/", updateViaCache: "none" });
  return navigator.serviceWorker.ready;
}

export function PhoneApp({ vapidPublicKey, enabled }: { vapidPublicKey: string | null; enabled: boolean }) {
  const support = useSyncExternalStore<Support>(never, detect, () => "loading");
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<PushActionResult | null>(null);

  useEffect(() => {
    if (support !== "ready") return;
    void registration()
      .then((r) => r.pushManager.getSubscription())
      .then((s) => setEndpoint(s?.endpoint ?? null))
      .catch((e: unknown) => console.warn("could not read the push subscription", e));
  }, [support]);

  async function run(work: () => Promise<PushActionResult>) {
    setBusy(true);
    setResult(null);
    try {
      setResult(await work());
    } catch (e) {
      console.warn("push action failed", e);
      setResult({ ok: false, message: "That did not work. Try again." });
    } finally {
      setBusy(false);
    }
  }

  const turnOn = () =>
    run(async () => {
      // First, straight from the tap: iOS refuses to ask otherwise.
      if ((await Notification.requestPermission()) !== "granted") {
        return { ok: false, message: "Notifications are blocked. Allow them in the phone's Settings, then try again." };
      }
      const key = keyBytes(vapidPublicKey ?? "");
      const manager = (await registration()).pushManager;
      let subscription = await manager.getSubscription();
      // A subscription made for old server keys can never be delivered to.
      if (subscription && !sameBytes(subscription.options.applicationServerKey, key)) {
        await subscription.unsubscribe();
        subscription = null;
      }
      subscription ??= await manager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
      const saved = await subscribePushAction(subscription.toJSON());
      if (saved.ok) setEndpoint(subscription.endpoint);
      return saved;
    });

  const turnOff = () =>
    run(async () => {
      const subscription = await (await registration()).pushManager.getSubscription();
      await subscription?.unsubscribe();
      const done = await unsubscribePushAction(subscription?.endpoint ?? endpoint ?? "");
      setEndpoint(null);
      return done;
    });

  return (
    <FeatureCard
      collapsible
      level={3}
      id="phone"
      title="Phone app"
      status={!vapidPublicKey ? "Notifications aren't set up on this server" : enabled ? "Notifications allowed · turn on per device" : "Notifications paused"}
    >
      <ol className="list-decimal pl-5 text-sm text-muted">
        <li>Connect the Tailscale app on your phone.</li>
        <li>Open this site in Safari, tap Share, then “Add to Home Screen”.</li>
        <li>Open ApplyOS from the Home Screen, sign in, and turn notifications on here.</li>
      </ol>
      {support === "install_first" ? (
        <p role="status" className="text-sm">On iPhone and iPad, notifications only work in the Home Screen app. Do steps 2 and 3 first.</p>
      ) : null}
      {support === "insecure" ? <p role="status" className="text-sm">Notifications need the https:// address of this site.</p> : null}
      {support === "unsupported" ? <p role="status" className="text-sm">This browser does not support push notifications (iOS needs 16.4 or later).</p> : null}
      {!vapidPublicKey ? <p role="status" className="text-sm">Notifications aren&apos;t set up on this server yet. Ask the person who runs it.</p> : null}
      {vapidPublicKey && support === "ready" ? (
        <div className="flex flex-wrap items-center gap-2">
          {endpoint && enabled ? (
            <button type="button" className={btn} disabled={busy} onClick={() => void turnOff()}>Turn off on this device</button>
          ) : (
            <button type="button" className={btn} disabled={busy} onClick={() => void turnOn()}>Turn on notifications</button>
          )}
        </div>
      ) : null}
      {vapidPublicKey ? (
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btn} disabled={busy} onClick={() => void run(sendTestPushAction)}>Send test notification</button>
          <button type="button" className={btn} disabled={busy} onClick={() => void run(() => setPushEnabledAction(!enabled))}>
            {enabled ? "Pause all notifications" : "Resume notifications"}
          </button>
        </div>
      ) : null}
      {result ? <p role="status" className={`text-sm ${result.ok ? "text-link" : "text-danger-ink"}`}>{result.message}</p> : null}
    </FeatureCard>
  );
}
