import "server-only";
import { cache } from "react";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { pressDeviceName, type PressDevice } from "@/domain/submit-press";
import { getAuth } from "./auth";

export interface VerifiedSession {
  userId: string;
  email: string;
  name: string;
  /** For the record of who pressed Submit (db/submit-presses.ts). Never an authorization input. */
  device?: PressDevice;
}

/** Resolve the session for this request (deduplicated per render). Returns null when signed out. */
export const getSession = cache(async (): Promise<VerifiedSession | null> => {
  const h = await headers();
  const s = await getAuth().api.getSession({ headers: h });
  if (!s) return null;
  return {
    userId: s.user.id, email: s.user.email, name: s.user.name,
    device: { sessionId: s.session.id, signedInAt: s.session.createdAt, device: pressDeviceName(h.get("user-agent")) },
  };
});

/**
 * Data Access Layer entry point. Call this inside every page, route handler and Server Action
 * that touches user data; layouts and the proxy are not security boundaries.
 */
export const verifySession = cache(async (): Promise<VerifiedSession> => {
  const s = await getSession();
  if (!s) redirect("/login");
  return s;
});
