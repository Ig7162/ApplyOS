"use client";

import { signOutAction } from "@/app/actions-auth";
import { unsubscribePushAction } from "@/app/profile/push-actions";

/** Signing out on a device also stops its notifications, so they do not keep arriving for a signed-out phone. */
export function SignOutButton({ className }: { className: string }) {
  async function signOut() {
    try {
      const registration = await navigator.serviceWorker?.getRegistration();
      const subscription = await registration?.pushManager?.getSubscription();
      if (subscription) {
        await unsubscribePushAction(subscription.endpoint);
        await subscription.unsubscribe();
      }
    } catch (e) {
      console.warn("could not turn off notifications on sign out", e);
    }
    await signOutAction();
  }
  return (
    <form action={signOut}>
      <button type="submit" className={className}>Sign out</button>
    </form>
  );
}
