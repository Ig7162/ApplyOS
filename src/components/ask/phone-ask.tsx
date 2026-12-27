"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/**
 * On a phone, a waiting or prepared application with a question still open opens on "Just the question". Decided once, when the page is first
 * opened: a run that pauses while the user is watching never pulls them away, and `?view=` keeps the full page.
 */
export function PhoneAsk({ applicationId, needsUser }: { applicationId: string; needsUser: boolean }) {
  const router = useRouter();
  const decided = useRef(false);
  useEffect(() => {
    if (decided.current) return;
    decided.current = true;
    const query = new URLSearchParams(window.location.search);
    if (needsUser && !query.has("view") && !window.location.hash && window.matchMedia("(max-width: 639px)").matches) {
      router.replace(`/applications/${applicationId}/ask`);
    }
  }, [applicationId, needsUser, router]);
  return null;
}
